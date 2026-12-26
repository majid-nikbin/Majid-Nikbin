import { NmeaLogEntry, SerialPortStatus } from '../types';
import { parseNmeaSentence } from '../utils/nmea';
import { WebUsbDriver } from './webUsbDriver';

export interface KnownUsbDriver {
  vendorId: number;
  vendorHex: string;
  name: string;
  chipsets: string;
}

export interface NativeUsbDeviceInfo {
  deviceName: string;
  vendorId: string;
  productId: string;
  driverName: string;
  driverType: string;
  productName: string;
  manufacturerName: string;
  hasPermission: boolean;
}

export class MultipleUsbDevicesError extends Error {
  public devices: NativeUsbDeviceInfo[];
  constructor(devices: NativeUsbDeviceInfo[]) {
    super('Multiple USB serial converters detected. Please select one.');
    this.name = 'MultipleUsbDevicesError';
    this.devices = devices;
  }
}

export const KNOWN_USB_DRIVERS: KnownUsbDriver[] = [
  { vendorId: 0x1a86, vendorHex: '0x1A86', name: 'WCH / QinHeng', chipsets: 'CH340, CH341, CH9102, CH343, CH347, MAX485' },
  { vendorId: 0x10c4, vendorHex: '0x10C4', name: 'Silicon Labs', chipsets: 'CP2101, CP2102/N, CP2104, CP2105, CP2108' },
  { vendorId: 0x0403, vendorHex: '0x0403', name: 'FTDI', chipsets: 'FT232R, FT232H, FT230X, FT2232, FT4232' },
  { vendorId: 0x067b, vendorHex: '0x067B', name: 'Prolific', chipsets: 'PL2303, PL2303HX, TA, RA, GC, GT, GL' },
  { vendorId: 0x04e2, vendorHex: '0x04E2', name: 'Exar / MaxLinear', chipsets: 'XR21V1410, XR21B1411, XR21B1420' },
  { vendorId: 0x04b4, vendorHex: '0x04B4', name: 'Cypress / Infineon', chipsets: 'CY7C65213, CY7C65215' },
  { vendorId: 0x9710, vendorHex: '0x9710', name: 'MosChip', chipsets: 'MCS7820, MCS7840, MCS7703' },
  { vendorId: 0x0b95, vendorHex: '0x0B95', name: 'ASIX', chipsets: 'USB Serial Bridge' },
  { vendorId: 0x2341, vendorHex: '0x2341', name: 'Arduino / CDC', chipsets: 'Uno, Mega, Leonardo, Due' },
  { vendorId: 0x303a, vendorHex: '0x303A', name: 'Espressif', chipsets: 'ESP32-S2/S3/C3/C6 USB Serial' },
  { vendorId: 0x2e8a, vendorHex: '0x2E8A', name: 'Raspberry Pi', chipsets: 'RP2040, Pico USB Serial' },
  { vendorId: 0x0483, vendorHex: '0x0483', name: 'STMicroelectronics', chipsets: 'STM32 Virtual COM Port' },
  { vendorId: 0x1546, vendorHex: '0x1546', name: 'u-blox', chipsets: 'GNSS USB Serial Receiver' },
];

type StatusListener = (status: SerialPortStatus) => void;
type LogListener = (entry: NmeaLogEntry) => void;

interface NativeUsbEventEnvelope {
  event: 'connected' | 'disconnected' | 'detached' | 'attached' | 'devices_changed' | 'data' | 'error' | 'permission_denied';
  payload?: any;
}

class SerialService {
  private port: any = null;
  private reader: any = null;
  private usbDriver: WebUsbDriver | null = null;
  private isUsingWebUsb = false;
  private isUsingNativeUsb = false;
  private keepReading = false;
  private statusListeners: Set<StatusListener> = new Set();
  private logListeners: Set<LogListener> = new Set();
  private nativeDecoder = new TextDecoder('utf-8', { fatal: false });
  private pendingNativeConnect: {
    resolve: (val: boolean) => void;
    reject: (err: Error) => void;
    timer: number;
  } | null = null;

  private status: SerialPortStatus = {
    connected: false,
    baudRate: 4800,
    bytesSent: 0,
    bytesReceived: 0,
    sentencesSent: 0,
    sentencesReceived: 0,
    isSimulated: false,
  };

  private simInterval: any = null;
  private rxBuffer = '';

  constructor() {
    if (typeof window !== 'undefined') {
      // Register native Android USB Serial event receiver
      window.__onMarinerUsbEvent = (envelope: NativeUsbEventEnvelope) => {
        this.handleNativeUsbEvent(envelope);
      };

      if (typeof navigator !== 'undefined' && 'serial' in navigator) {
        (navigator as any).serial.addEventListener('disconnect', (event: any) => {
          if (this.port === event.target) {
            this.disconnect();
          }
        });
      }
    }
  }

  public isNativeUsbSupported(): boolean {
    if (typeof window === 'undefined') return false;
    const bridge = (window as any).MarinerUsbSerial;
    if (!bridge || typeof bridge.isSupported !== 'function') return false;
    try {
      return Boolean(bridge.isSupported());
    } catch {
      return false;
    }
  }

  public isWebSerialSupported(): boolean {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  public isWebUsbSupported(): boolean {
    return typeof navigator !== 'undefined' && 'usb' in navigator;
  }

  public isAnyHardwareUsbSupported(): boolean {
    return this.isNativeUsbSupported() || this.isWebUsbSupported() || this.isWebSerialSupported();
  }

  public listNativeUsbDevices(): NativeUsbDeviceInfo[] {
    if (!this.isNativeUsbSupported()) return [];
    try {
      const raw = (window as any).MarinerUsbSerial.listDevices();
      const parsed = JSON.parse(raw || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  public getStatus(): SerialPortStatus {
    return { ...this.status };
  }

  public subscribeStatus(cb: StatusListener): () => void {
    this.statusListeners.add(cb);
    cb(this.getStatus());
    return () => this.statusListeners.delete(cb);
  }

  public subscribeLog(cb: LogListener): () => void {
    this.logListeners.add(cb);
    return () => this.logListeners.delete(cb);
  }

  private notifyStatus() {
    const s = this.getStatus();
    this.statusListeners.forEach((cb) => cb(s));
  }

  private notifyLog(entry: NmeaLogEntry) {
    this.logListeners.forEach((cb) => cb(entry));
  }

  private decodeBase64ToBytes(b64: string): Uint8Array {
    const binary = atob(b64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  private handleNativeUsbEvent(envelope: NativeUsbEventEnvelope) {
    if (!envelope || !envelope.event) return;
    const { event, payload } = envelope;

    switch (event) {
      case 'connected': {
        this.isUsingNativeUsb = true;
        this.isUsingWebUsb = false;
        this.rxBuffer = '';
        this.nativeDecoder = new TextDecoder('utf-8', { fatal: false });
        const baud = Number(payload?.baudRate) || this.status.baudRate || 4800;
        const driverName = payload?.driverName || payload?.productName || 'USB Serial Adapter';
        this.status = {
          connected: true,
          portName: `${driverName} (${baud} baud)`,
          baudRate: baud,
          driverType: `Native USB: ${driverName}`,
          vendorId: payload?.vendorId,
          productId: payload?.productId,
          bytesSent: 0,
          bytesReceived: 0,
          sentencesSent: 0,
          sentencesReceived: 0,
          isSimulated: false,
          error: undefined,
        };
        this.notifyStatus();

        if (this.pendingNativeConnect) {
          window.clearTimeout(this.pendingNativeConnect.timer);
          const { resolve } = this.pendingNativeConnect;
          this.pendingNativeConnect = null;
          resolve(true);
        }
        break;
      }
      case 'data': {
        if (!this.isUsingNativeUsb || !payload?.b64) return;
        try {
          const bytes = this.decodeBase64ToBytes(payload.b64);
          this.status.bytesReceived += bytes.byteLength;
          const text = this.nativeDecoder.decode(bytes, { stream: true });
          if (text) {
            this.handleIncomingRawText(text);
          }
        } catch {}
        break;
      }
      case 'permission_denied':
      case 'error': {
        const msg = payload?.message || 'USB connection failed.';
        this.status = {
          ...this.status,
          connected: false,
          error: msg,
        };
        this.notifyStatus();
        if (this.pendingNativeConnect) {
          window.clearTimeout(this.pendingNativeConnect.timer);
          const { reject } = this.pendingNativeConnect;
          this.pendingNativeConnect = null;
          const err = new Error(msg);
          err.name = event === 'permission_denied' ? 'NotAllowedError' : 'UsbError';
          reject(err);
        }
        break;
      }
      case 'detached':
      case 'disconnected': {
        this.isUsingNativeUsb = false;
        this.status = {
          connected: false,
          baudRate: this.status.baudRate,
          bytesSent: 0,
          bytesReceived: 0,
          sentencesSent: 0,
          sentencesReceived: 0,
          isSimulated: false,
          error: event === 'detached' ? 'USB adapter unplugged.' : undefined,
        };
        this.notifyStatus();
        if (this.pendingNativeConnect && event === 'detached') {
          window.clearTimeout(this.pendingNativeConnect.timer);
          const { reject } = this.pendingNativeConnect;
          this.pendingNativeConnect = null;
          reject(new Error('USB adapter unplugged.'));
        }
        break;
      }
      default:
        break;
    }
  }

  /**
   * Connect directly via built-in Native Android USB Serial Drivers (works inside APK on Samsung & all Android devices)
   */
  public async connectNativeUsb(deviceName: string = '', baudRate: number = 4800): Promise<boolean> {
    if (!this.isNativeUsbSupported()) {
      throw new Error('Native Android USB Serial bridge is not available.');
    }

    // Cancel any previous pending connect
    if (this.pendingNativeConnect) {
      window.clearTimeout(this.pendingNativeConnect.timer);
      this.pendingNativeConnect = null;
    }

    // If no specific device was requested, inspect connected devices
    let targetDevice = deviceName;
    if (!targetDevice) {
      const devices = this.listNativeUsbDevices();
      if (devices.length === 0) {
        const err = new Error('No USB serial converter detected. Make sure your OTG cable is data-capable and firmly plugged in.');
        err.name = 'NoUsbDeviceError';
        this.status = { ...this.status, connected: false, error: err.message };
        this.notifyStatus();
        throw err;
      }
      if (devices.length > 1) {
        throw new MultipleUsbDevicesError(devices);
      }
      targetDevice = devices[0].deviceName;
    }

    if (this.simInterval) {
      clearInterval(this.simInterval);
      this.simInterval = null;
    }

    return new Promise<boolean>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        if (this.pendingNativeConnect) {
          this.pendingNativeConnect = null;
          reject(new Error('USB permission timed out. Please tap OK on the Android USB dialog and try again.'));
        }
      }, 30000);

      this.pendingNativeConnect = { resolve, reject, timer };
      try {
        (window as any).MarinerUsbSerial.requestPermissionAndConnect(targetDevice, baudRate);
      } catch (err: any) {
        window.clearTimeout(timer);
        this.pendingNativeConnect = null;
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  /**
   * Connect via WebUSB (Browser fallback for Chrome Android & CH340/CP210x/FTDI/PL2303)
   */
  public async connectWebUsb(baudRate: number = 4800): Promise<boolean> {
    this.disconnect();
    this.usbDriver = new WebUsbDriver();

    try {
      const devInfo = await this.usbDriver.requestAndOpen(baudRate);
      this.isUsingWebUsb = true;
      this.isUsingNativeUsb = false;

      this.status = {
        connected: true,
        portName: `${devInfo.name} (${baudRate} baud)`,
        baudRate,
        driverType: `WebUSB: ${devInfo.name}`,
        vendorId: devInfo.vendorId,
        productId: devInfo.productId,
        bytesSent: 0,
        bytesReceived: 0,
        sentencesSent: 0,
        sentencesReceived: 0,
        isSimulated: false,
        error: undefined,
      };
      this.notifyStatus();

      this.usbDriver.startReading((chunk) => {
        this.status.bytesReceived += chunk.length;
        this.handleIncomingRawText(chunk);
      });

      return true;
    } catch (err: any) {
      this.isUsingWebUsb = false;
      this.status = {
        ...this.status,
        connected: false,
        error: err?.message || 'WebUSB connection failed',
      };
      this.notifyStatus();
      throw err;
    }
  }

  /**
   * Connect via Web Serial API (Desktop Chrome/Edge CDC ACM)
   */
  public async connectWebSerial(baudRate: number = 4800): Promise<boolean> {
    if (!this.isWebSerialSupported()) {
      throw new Error('Web Serial API is not supported on this browser engine.');
    }

    try {
      try {
        this.port = await (navigator as any).serial.requestPort();
      } catch {
        this.port = await (navigator as any).serial.requestPort({});
      }

      const info = this.port.getInfo ? this.port.getInfo() : {};
      const vendorHex = info.usbVendorId ? `0x${info.usbVendorId.toString(16).toUpperCase()}` : undefined;
      const productHex = info.usbProductId ? `0x${info.usbProductId.toString(16).toUpperCase()}` : undefined;

      const matchedDriver = KNOWN_USB_DRIVERS.find((d) => d.vendorId === info.usbVendorId);
      const driverType = matchedDriver
        ? `${matchedDriver.name} (${matchedDriver.chipsets})`
        : vendorHex
        ? `USB Serial (${vendorHex})`
        : 'Generic USB-UART';

      await this.port.open({
        baudRate,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        flowControl: 'none',
      });

      if (this.port.setSignals) {
        try {
          await this.port.setSignals({ dataTerminalReady: true, requestToSend: true });
        } catch {}
      }

      this.isUsingWebUsb = false;
      this.isUsingNativeUsb = false;
      this.status = {
        connected: true,
        portName: `USB OTG Serial (${baudRate} baud)`,
        baudRate,
        driverType,
        vendorId: vendorHex,
        productId: productHex,
        bytesSent: 0,
        bytesReceived: 0,
        sentencesSent: 0,
        sentencesReceived: 0,
        isSimulated: false,
        error: undefined,
      };
      this.notifyStatus();

      this.startReading();
      return true;
    } catch (err: any) {
      this.status = {
        ...this.status,
        connected: false,
        error: err?.message || 'Connection cancelled or failed',
      };
      this.notifyStatus();
      throw err;
    }
  }

  /**
   * Smart connect:
   *  1. Native Android USB Serial (inside APK — works on Samsung & all Android phones without Chrome)
   *  2. WebUSB (browser)
   *  3. Web Serial (desktop browser)
   */
  public async connect(baudRate: number = 4800, nativeDeviceName: string = ''): Promise<boolean> {
    if (this.isNativeUsbSupported()) {
      return await this.connectNativeUsb(nativeDeviceName, baudRate);
    }
    if (this.isWebUsbSupported()) {
      try {
        return await this.connectWebUsb(baudRate);
      } catch (usbErr: any) {
        if (usbErr.name === 'NotFoundError' || usbErr.message?.includes('No device selected')) {
          throw usbErr;
        }
        if (this.isWebSerialSupported()) {
          return await this.connectWebSerial(baudRate);
        }
        throw usbErr;
      }
    }
    if (this.isWebSerialSupported()) {
      return await this.connectWebSerial(baudRate);
    }
    throw new Error('No USB Serial driver available in this environment.');
  }

  public async setBaudRate(baudRate: number): Promise<boolean> {
    this.status.baudRate = baudRate;
    if (this.isUsingNativeUsb && this.isNativeUsbSupported()) {
      const ok = Boolean((window as any).MarinerUsbSerial.setBaudRate(baudRate));
      this.notifyStatus();
      return ok;
    }
    if (this.isUsingWebUsb && this.usbDriver) {
      const ok = await this.usbDriver.setBaudRate(baudRate);
      this.notifyStatus();
      return ok;
    }
    this.notifyStatus();
    return false;
  }

  /**
   * Connect in Simulated Mode (for testing/preview or devices without physical USB plugged in)
   */
  public connectSimulated(baudRate: number = 4800) {
    this.disconnect();
    this.status = {
      connected: true,
      portName: `Virtual OTG Bridge (${baudRate} baud)`,
      baudRate,
      driverType: 'Virtual NMEA 0183 Loopback Simulator',
      vendorId: '0x1A86 (Simulated MAX485/CH340)',
      productId: '0x7523',
      bytesSent: 0,
      bytesReceived: 0,
      sentencesSent: 0,
      sentencesReceived: 0,
      isSimulated: true,
      error: undefined,
    };
    this.notifyStatus();

    let simHeading = 45;
    this.simInterval = setInterval(() => {
      if (!this.status.connected || !this.status.isSimulated) return;
      simHeading = (simHeading + 0.4) % 360;
      const hdgStr = simHeading.toFixed(1);
      const testSentence = `$HEHDT,${hdgStr},T*${simHeading > 180 ? '2A' : '1F'}`;

      const parsed = parseNmeaSentence(testSentence);
      this.status.bytesReceived += testSentence.length;
      this.status.sentencesReceived += 1;
      this.notifyStatus();

      this.notifyLog({
        id: Math.random().toString(36).substring(2, 9),
        timestamp: new Date().toISOString().substring(11, 19),
        direction: 'RX',
        raw: testSentence,
        sentenceType: parsed.type,
        isValidChecksum: parsed.isValid,
        parsedSummary: parsed.summary,
      });
    }, 2000);
  }

  private async startReading() {
    this.keepReading = true;
    this.rxBuffer = '';

    while (this.port && this.port.readable && this.keepReading) {
      try {
        const textDecoder = new TextDecoderStream();
        const readableStreamClosed = this.port.readable.pipeTo(textDecoder.writable);
        const reader = textDecoder.readable.getReader();
        this.reader = reader;

        while (this.keepReading) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) {
            this.status.bytesReceived += value.length;
            this.handleIncomingRawText(value);
          }
        }

        reader.releaseLock();
        await readableStreamClosed.catch(() => {});
      } catch (err: any) {
        if (this.keepReading) {
          console.warn('Serial read error:', err);
        }
        break;
      }
    }
  }

  private handleIncomingRawText(chunk: string) {
    this.rxBuffer += chunk;
    const lines = this.rxBuffer.split(/\r\n|\n|\r/);
    this.rxBuffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.length > 0) {
        this.status.sentencesReceived += 1;
        const parsed = parseNmeaSentence(trimmed);
        this.notifyLog({
          id: Math.random().toString(36).substring(2, 9),
          timestamp: new Date().toISOString().substring(11, 19),
          direction: 'RX',
          raw: trimmed,
          sentenceType: parsed.type,
          isValidChecksum: parsed.isValid,
          parsedSummary: parsed.summary,
        });
      }
    }
    this.notifyStatus();
  }

  /**
   * Send NMEA sentences over Native Android USB Serial / WebUSB / Web Serial
   */
  public async writeSentences(sentences: string[]): Promise<boolean> {
    if (!this.status.connected) return false;

    const payload = sentences.join('');
    const now = new Date().toISOString().substring(11, 19);

    for (const s of sentences) {
      const trimmed = s.trim();
      const parsed = parseNmeaSentence(trimmed);
      this.notifyLog({
        id: Math.random().toString(36).substring(2, 9),
        timestamp: now,
        direction: 'TX',
        raw: trimmed,
        sentenceType: parsed.type,
        isValidChecksum: parsed.isValid,
        parsedSummary: parsed.summary,
      });
      this.status.sentencesSent += 1;
      this.status.bytesSent += s.length;
    }
    this.notifyStatus();

    if (this.status.isSimulated) {
      return true;
    }

    if (this.isUsingNativeUsb && this.isNativeUsbSupported()) {
      try {
        return Boolean((window as any).MarinerUsbSerial.writeText(payload));
      } catch {
        return false;
      }
    }

    if (this.isUsingWebUsb && this.usbDriver) {
      return await this.usbDriver.write(payload);
    }

    if (this.port && this.port.writable) {
      try {
        const encoder = new TextEncoder();
        const data = encoder.encode(payload);
        const writer = this.port.writable.getWriter();
        try {
          await writer.write(data);
        } finally {
          writer.releaseLock();
        }
        return true;
      } catch (err: any) {
        console.error('Serial write failed:', err);
        return false;
      }
    }

    return false;
  }

  /**
   * Disconnect and release USB port
   */
  public async disconnect() {
    this.keepReading = false;
    if (this.pendingNativeConnect) {
      window.clearTimeout(this.pendingNativeConnect.timer);
      this.pendingNativeConnect = null;
    }
    if (this.simInterval) {
      clearInterval(this.simInterval);
      this.simInterval = null;
    }

    if (this.isUsingNativeUsb && this.isNativeUsbSupported()) {
      try {
        (window as any).MarinerUsbSerial.disconnect();
      } catch {}
      this.isUsingNativeUsb = false;
    }

    if (this.usbDriver) {
      try {
        await this.usbDriver.close();
      } catch {}
      this.usbDriver = null;
    }

    if (this.reader) {
      try {
        await this.reader.cancel();
      } catch {}
      this.reader = null;
    }

    if (this.port) {
      try {
        await this.port.close();
      } catch {}
      this.port = null;
    }

    this.isUsingWebUsb = false;
    this.status = {
      connected: false,
      baudRate: this.status.baudRate,
      bytesSent: 0,
      bytesReceived: 0,
      sentencesSent: 0,
      sentencesReceived: 0,
      isSimulated: false,
      error: undefined,
    };
    this.notifyStatus();
  }
}

export const serialService = new SerialService();
