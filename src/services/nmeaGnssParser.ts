import { GnssConstellation, GnssDopData, GnssSatellite } from '../types';
import { serialService } from './serialService';

/**
 * Parses live incoming NMEA 0183 GSV and GSA sentences from USB OTG serial receivers
 * ($GPGSV, $GLGSV, $GAGSV, $GBGSV, $BDGSV, $GQGSV, $GNGSA) into structured satellite arrays.
 */
class NmeaGnssStreamTracker {
  private gsvBuffer: Record<string, GnssSatellite[]> = {};
  private currentConstellationSats: Record<string, { sats: GnssSatellite[]; updatedAt: number }> = {};
  private usedPrnsByConstellation: Record<string, Set<number>> = {};
  private dop: GnssDopData = { pdop: null, hdop: null, vdop: null };
  private unsub: (() => void) | null = null;
  private listeners: Set<() => void> = new Set();

  public start() {
    if (this.unsub) return;
    this.unsub = serialService.subscribeLog((entry) => {
      if (entry.direction !== 'RX' || !entry.isValidChecksum) return;
      this.processSentence(entry.raw);
    });
  }

  public subscribe(cb: () => void): () => void {
    this.start();
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private notify() {
    this.listeners.forEach((cb) => cb());
  }

  private mapTalkerToConstellation(talker: string): GnssConstellation {
    switch (talker) {
      case 'GP':
        return 'GPS';
      case 'GL':
        return 'GLONASS';
      case 'GA':
        return 'GALILEO';
      case 'GB':
      case 'BD':
        return 'BEIDOU';
      case 'GQ':
      case 'QZ':
        return 'QZSS';
      default:
        return 'GPS';
    }
  }

  private defaultBand(c: GnssConstellation): string {
    switch (c) {
      case 'GALILEO':
        return 'E1';
      case 'BEIDOU':
        return 'B1';
      case 'GLONASS':
        return 'G1';
      default:
        return 'L1';
    }
  }

  private processSentence(raw: string) {
    const clean = raw.trim();
    if (!clean.startsWith('$')) return;
    const starIdx = clean.indexOf('*');
    const body = starIdx > 0 ? clean.substring(1, starIdx) : clean.substring(1);
    const parts = body.split(',');
    const header = parts[0] || '';
    if (header.length < 5) return;

    const talker = header.substring(0, 2);
    const type = header.substring(2);

    if (type === 'GSA' && parts.length >= 18) {
      const pdop = parseFloat(parts[15]);
      const hdop = parseFloat(parts[16]);
      const vdop = parseFloat(parts[17]);
      if (!isNaN(pdop)) this.dop.pdop = pdop;
      if (!isNaN(hdop)) this.dop.hdop = hdop;
      if (!isNaN(vdop)) this.dop.vdop = vdop;

      const cKey = talker === 'GN' ? 'GN' : this.mapTalkerToConstellation(talker);
      const set = new Set<number>();
      for (let i = 3; i <= 14; i++) {
        const prn = parseInt(parts[i], 10);
        if (!isNaN(prn) && prn > 0) set.add(prn);
      }
      this.usedPrnsByConstellation[cKey] = set;
      this.notify();
    } else if (type === 'GSV' && parts.length >= 4) {
      const totalMsgs = parseInt(parts[1], 10);
      const msgNum = parseInt(parts[2], 10);
      if (isNaN(totalMsgs) || isNaN(msgNum) || msgNum < 1) return;

      const constellation = this.mapTalkerToConstellation(talker);
      const key = `${talker}`;

      if (msgNum === 1) {
        this.gsvBuffer[key] = [];
      }
      if (!this.gsvBuffer[key]) {
        this.gsvBuffer[key] = [];
      }

      const gnSet = this.usedPrnsByConstellation['GN'];
      const cSet = this.usedPrnsByConstellation[constellation];

      for (let i = 4; i + 3 < parts.length; i += 4) {
        const svid = parseInt(parts[i], 10);
        const el = parseFloat(parts[i + 1]);
        const az = parseFloat(parts[i + 2]);
        const cn0 = parseFloat(parts[i + 3]);

        if (isNaN(svid) || svid <= 0) continue;
        const normalizedSvid =
          constellation === 'GLONASS' && svid > 64 && svid <= 96 ? svid - 64 : svid;
        const used =
          (cSet?.has(svid) ?? false) ||
          (gnSet?.has(svid) ?? false) ||
          (!isNaN(cn0) && cn0 >= 22 && !isNaN(el) && el >= 10);

        this.gsvBuffer[key].push({
          svid: normalizedSvid,
          constellation,
          elevation: isNaN(el) ? 0 : el,
          azimuth: isNaN(az) ? 0 : az,
          cn0: isNaN(cn0) ? 0 : cn0,
          usedInFix: used,
          hasEphemeris: !isNaN(cn0) && cn0 > 15,
          hasAlmanac: true,
          band: this.defaultBand(constellation),
        });
      }

      if (msgNum >= totalMsgs) {
        this.currentConstellationSats[key] = {
          sats: this.gsvBuffer[key],
          updatedAt: Date.now(),
        };
        this.notify();
      }
    }
  }

  public getSatellites(): GnssSatellite[] {
    const now = Date.now();
    const all: GnssSatellite[] = [];
    for (const key of Object.keys(this.currentConstellationSats)) {
      const entry = this.currentConstellationSats[key];
      // Expire stale USB GSV bursts older than 8 seconds
      if (now - entry.updatedAt < 8000) {
        all.push(...entry.sats);
      }
    }
    return all;
  }

  public getDop(): GnssDopData {
    return { ...this.dop };
  }
}

export const nmeaGnssTracker = new NmeaGnssStreamTracker();
