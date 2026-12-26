// Standard USB-to-Serial Vendor IDs
export const USB_VENDOR_IDS = [
  { vendorId: 0x1a86, name: 'CH340 / CH341 / CH9102 / CH343 (WCH)' },
  { vendorId: 0x10c4, name: 'CP2102 / CP2104 / CP2108 (Silicon Labs)' },
  { vendorId: 0x0403, name: 'FT232 / FT2232 / FT230X (FTDI)' },
  { vendorId: 0x067b, name: 'PL2303 / HX / TA / GC (Prolific)' },
  { vendorId: 0x04e2, name: 'XR21x (Exar / MaxLinear)' },
  { vendorId: 0x04b4, name: 'CY7C652xx (Cypress / Infineon)' },
  { vendorId: 0x9710, name: 'MCS7820 / MCS7840 (MosChip)' },
  { vendorId: 0x0b95, name: 'ASIX USB Serial' },
  { vendorId: 0x2341, name: 'Arduino CDC-ACM' },
  { vendorId: 0x2a03, name: 'Arduino.org CDC-ACM' },
  { vendorId: 0x303a, name: 'ESP32 Serial' },
  { vendorId: 0x2e8a, name: 'Raspberry Pi Pico / RP2040' },
  { vendorId: 0x0483, name: 'STM32 Virtual COM' },
  { vendorId: 0x16c0, name: 'Teensy USB Serial' },
  { vendorId: 0x1546, name: 'u-blox GNSS Receiver' },
  { vendorId: 0x04d8, name: 'Microchip CDC Serial' },
  { vendorId: 0x03eb, name: 'Atmel CDC Serial' },
  { vendorId: 0x1fc9, name: 'NXP USB Serial' },
  { vendorId: 0x1915, name: 'Nordic nRF Serial' },
  { vendorId: 0x2c7c, name: 'Quectel GNSS / Modem' },
  { vendorId: 0x1e0e, name: 'SimCom GNSS / Modem' },
];

export class WebUsbDriver {
  private device: any = null;
  private interfaceNumber = 0;
  private controlInterfaceNumber = 0;
  private endpointIn = 0;
  private endpointOut = 0;
  private keepReading = false;

  public isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'usb' in navigator;
  }

  public async requestAndOpen(baudRate: number = 4800): Promise<{
    name: string;
    vendorId: string;
    productId: string;
  }> {
    if (!this.isSupported()) {
      throw new Error('WebUSB is not supported in this browser.');
    }

    // Request device without vendor restriction so all connected OTG adapters show up
    this.device = await (navigator as any).usb.requestDevice({ filters: [] });

    await this.device.open();
    if (this.device.configuration === null) {
      await this.device.selectConfiguration(1);
    }

    // Find CDC control interface and Bulk IN / Bulk OUT data interface
    const config = this.device.configuration;
    let foundInterface = false;
    let ctrlIface = -1;

    if (config) {
      for (const iface of config.interfaces) {
        for (const alt of iface.alternates) {
          if (alt.interfaceClass === 0x02 && ctrlIface === -1) {
            ctrlIface = iface.interfaceNumber;
          }
          let inEp = 0;
          let outEp = 0;
          for (const ep of alt.endpoints) {
            if (ep.direction === 'in' && ep.type === 'bulk' && inEp === 0) {
              inEp = ep.endpointNumber;
            } else if (ep.direction === 'out' && ep.type === 'bulk' && outEp === 0) {
              outEp = ep.endpointNumber;
            }
          }
          if (inEp > 0 && outEp > 0 && !foundInterface) {
            this.interfaceNumber = iface.interfaceNumber;
            this.endpointIn = inEp;
            this.endpointOut = outEp;
            foundInterface = true;
          }
        }
      }
      if (!foundInterface) {
        for (const iface of config.interfaces) {
          for (const alt of iface.alternates) {
            let inEp = 0;
            let outEp = 0;
            for (const ep of alt.endpoints) {
              if (ep.direction === 'in' && ep.type === 'bulk' && inEp === 0) inEp = ep.endpointNumber;
              else if (ep.direction === 'out' && ep.type === 'bulk' && outEp === 0) outEp = ep.endpointNumber;
            }
            if (inEp > 0 || outEp > 0) {
              this.interfaceNumber = iface.interfaceNumber;
              this.endpointIn = inEp || 1;
              this.endpointOut = outEp || 2;
              foundInterface = true;
              break;
            }
          }
          if (foundInterface) break;
        }
      }
    }

    this.controlInterfaceNumber = ctrlIface >= 0 ? ctrlIface : this.interfaceNumber;

    if (ctrlIface >= 0 && ctrlIface !== this.interfaceNumber) {
      try {
        await this.device.claimInterface(ctrlIface);
      } catch {}
    }

    try {
      await this.device.claimInterface(this.interfaceNumber);
    } catch (e) {
      console.warn('Could not claim interface immediately:', e);
    }

    await this.initBaudRate(baudRate);

    const vendorHex = `0x${this.device.vendorId.toString(16).toUpperCase().padStart(4, '0')}`;
    const productHex = `0x${this.device.productId.toString(16).toUpperCase().padStart(4, '0')}`;
    const matchedVendor = USB_VENDOR_IDS.find((v) => v.vendorId === this.device?.vendorId);
    const name = matchedVendor ? matchedVendor.name : this.device.productName || 'USB Serial Adapter';

    return {
      name,
      vendorId: vendorHex,
      productId: productHex,
    };
  }

  public async setBaudRate(baudRate: number): Promise<boolean> {
    if (!this.device) return false;
    await this.initBaudRate(baudRate);
    return true;
  }

  private async initBaudRate(baudRate: number) {
    if (!this.device) return;
    const safeBaud = Math.max(300, baudRate || 4800);
    const vid = this.device.vendorId;
    const pid = this.device.productId;

    try {
      // 1. WCH CH340 / CH341 / CH9102 classic vendor protocol (VID 0x1A86)
      if (vid === 0x1a86 && ![0x55d2, 0x55d3, 0x55d4, 0x55d5, 0x55d8, 0x55db, 0x55dc, 0x55dd].includes(pid)) {
        await this.device.controlTransferOut({
          requestType: 'vendor',
          recipient: 'device',
          request: 0xa1,
          value: 0x0000,
          index: 0x0000,
        }).catch(() => {});

        await this.device.controlTransferOut({
          requestType: 'vendor',
          recipient: 'device',
          request: 0x9a,
          value: 0x2518,
          index: 0x00c3, // 8N1
        }).catch(() => {});

        let factor = Math.floor(1532620800 / safeBaud);
        let divisor = 3;
        while (factor > 0xfff0 && divisor > 0) {
          factor >>= 3;
          divisor--;
        }
        if (factor > 0xfff0) factor = 0xfff0;
        factor = 0x10000 - factor;
        const reg1312 = (factor & 0xff00) | divisor;
        const reg0f2c = factor & 0x00ff;

        await this.device.controlTransferOut({
          requestType: 'vendor',
          recipient: 'device',
          request: 0x9a,
          value: 0x1312,
          index: reg1312,
        }).catch(() => {});

        await this.device.controlTransferOut({
          requestType: 'vendor',
          recipient: 'device',
          request: 0x9a,
          value: 0x0f2c,
          index: reg0f2c,
        }).catch(() => {});

        await this.device.controlTransferOut({
          requestType: 'vendor',
          recipient: 'device',
          request: 0xa4,
          value: 0x009f, // DTR=1, RTS=1 (active-low)
          index: 0,
        }).catch(() => {});
        return;
      }

      // 2. Silicon Labs CP2101 / CP2102 / CP2104 / CP2105 / CP2108 (VID 0x10C4)
      if (vid === 0x10c4) {
        await this.device.controlTransferOut({
          requestType: 'vendor',
          recipient: 'interface',
          request: 0x00, // IFC_ENABLE
          value: 0x0001,
          index: this.controlInterfaceNumber,
        }).catch(() => {});

        await this.device.controlTransferOut({
          requestType: 'vendor',
          recipient: 'interface',
          request: 0x03, // SET_LINE_CTL (8N1)
          value: 0x0800,
          index: this.controlInterfaceNumber,
        }).catch(() => {});

        const baudBuffer = new ArrayBuffer(4);
        new DataView(baudBuffer).setUint32(0, safeBaud, true);
        await this.device.controlTransferOut(
          {
            requestType: 'vendor',
            recipient: 'interface',
            request: 0x1e, // CP210X_SET_BAUDRATE
            value: 0x0000,
            index: this.controlInterfaceNumber,
          },
          baudBuffer
        ).catch(() => {});

        await this.device.controlTransferOut({
          requestType: 'vendor',
          recipient: 'interface',
          request: 0x07, // SET_MHS: DTR=1, RTS=1
          value: 0x0303,
          index: this.controlInterfaceNumber,
        }).catch(() => {});
        return;
      }

      // 3. FTDI FT232R / FT232H / FT230X / FT2232 / FT4232 (VID 0x0403)
      if (vid === 0x0403) {
        const portIdx = this.controlInterfaceNumber + 1;
        await this.device.controlTransferOut({
          requestType: 'vendor',
          recipient: 'device',
          request: 0x00, // SIO_RESET
          value: 0x0000,
          index: portIdx,
        }).catch(() => {});

        // Accurate 3MHz fractional baud rate divisor (fixed: 4800 = 0x0271, 9600 = 0x4138)
        const fracCode = [0, 3, 2, 4, 1, 5, 6, 7];
        const divisor8 = Math.max(8, Math.round((3000000 * 8) / safeBaud));
        const subDiv = fracCode[divisor8 & 0x07];
        const encoded = (divisor8 >> 3) | (subDiv << 14);
        const value = divisor8 === 8 ? 0 : encoded & 0xffff;
        const index = divisor8 === 8 ? (portIdx & 0xff) : (((encoded >> 8) & 0xff00) | (portIdx & 0xff));

        await this.device.controlTransferOut({
          requestType: 'vendor',
          recipient: 'device',
          request: 0x03, // SIO_SET_BAUDRATE
          value,
          index,
        }).catch(() => {});

        await this.device.controlTransferOut({
          requestType: 'vendor',
          recipient: 'device',
          request: 0x04, // SET_DATA 8N1
          value: 0x0008,
          index: portIdx,
        }).catch(() => {});

        await this.device.controlTransferOut({
          requestType: 'vendor',
          recipient: 'device',
          request: 0x02, // SET_FLOW_CTRL none
          value: 0x0000,
          index: portIdx,
        }).catch(() => {});

        await this.device.controlTransferOut({
          requestType: 'vendor',
          recipient: 'device',
          request: 0x01, // MODEM_CTRL DTR=1, RTS=1
          value: 0x0303,
          index: portIdx,
        }).catch(() => {});
        return;
      }

      // 4. Prolific PL2303 (VID 0x067B) — legacy & HX-N/GC
      if (vid === 0x067b) {
        const isHxn = [0x23a3, 0x23b3, 0x23c3, 0x23d3, 0x23e3, 0x23f3].includes(pid);
        if (isHxn) {
          await this.device.controlTransferOut({
            requestType: 'vendor',
            recipient: 'device',
            request: 0x80,
            value: 0x0007,
            index: 0x0000,
          }).catch(() => {});
        } else {
          await this.device.controlTransferIn({ requestType: 'vendor', recipient: 'device', request: 0x01, value: 0x8484, index: 0 }, 1).catch(() => {});
          await this.device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request: 0x01, value: 0x0404, index: 0 }).catch(() => {});
          await this.device.controlTransferIn({ requestType: 'vendor', recipient: 'device', request: 0x01, value: 0x8484, index: 0 }, 1).catch(() => {});
          await this.device.controlTransferIn({ requestType: 'vendor', recipient: 'device', request: 0x01, value: 0x8383, index: 0 }, 1).catch(() => {});
          await this.device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request: 0x01, value: 0x0000, index: 1 }).catch(() => {});
          await this.device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request: 0x01, value: 0x0001, index: 0 }).catch(() => {});
          await this.device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request: 0x01, value: 0x0002, index: 0x0044 }).catch(() => {});
        }
      }

      // 5. Standard USB CDC-ACM Set Line Coding + Control Line State (used by CDC, CH343/CH9102, PL2303, Exar, Cypress, Generic)
      const lineCoding = new ArrayBuffer(7);
      const view = new DataView(lineCoding);
      view.setUint32(0, safeBaud, true);
      view.setUint8(4, 0); // 1 stop bit
      view.setUint8(5, 0); // no parity
      view.setUint8(6, 8); // 8 data bits

      await this.device.controlTransferOut(
        {
          requestType: 'class',
          recipient: 'interface',
          request: 0x20, // SET_LINE_CODING
          value: 0x0000,
          index: this.controlInterfaceNumber,
        },
        lineCoding
      ).catch(() => {});

      await this.device.controlTransferOut({
        requestType: 'class',
        recipient: 'interface',
        request: 0x22, // SET_CONTROL_LINE_STATE (DTR=1, RTS=1)
        value: 0x0003,
        index: this.controlInterfaceNumber,
      }).catch(() => {});

      if (vid === 0x04e2) {
        await this.device.controlTransferOut({
          requestType: 'vendor',
          recipient: 'device',
          request: 0x00,
          value: 0x0003,
          index: 0x0800 | (this.controlInterfaceNumber & 0xff),
        }).catch(() => {});
      }
    } catch (err) {
      console.warn('Vendor-specific baud init notice:', err);
    }
  }

  public async startReading(onData: (chunk: string) => void) {
    if (!this.device || !this.endpointIn) return;
    this.keepReading = true;
    const isFtdi = this.device.vendorId === 0x0403;
    const decoder = new TextDecoder('utf-8', { fatal: false });

    while (this.keepReading && this.device) {
      try {
        const result = await this.device.transferIn(this.endpointIn, 64);
        if (result.data && result.data.byteLength > 0) {
          let bytes = new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength);
          if (isFtdi) {
            if (bytes.byteLength <= 2) continue;
            bytes = bytes.subarray(2);
          }
          const text = decoder.decode(bytes, { stream: true });
          if (text) {
            onData(text);
          }
        }
      } catch {
        if (this.keepReading) {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
    }
  }

  public async write(text: string): Promise<boolean> {
    if (!this.device || !this.endpointOut) return false;
    try {
      const encoder = new TextEncoder();
      const data = encoder.encode(text);
      const chunkSize = 64;
      for (let offset = 0; offset < data.length; offset += chunkSize) {
        const chunk = data.subarray(offset, Math.min(offset + chunkSize, data.length));
        await this.device.transferOut(this.endpointOut, chunk);
      }
      return true;
    } catch (err) {
      console.warn('WebUSB write error:', err);
      return false;
    }
  }

  public async close() {
    this.keepReading = false;
    if (this.device) {
      try {
        await this.device.releaseInterface(this.interfaceNumber);
        if (this.controlInterfaceNumber !== this.interfaceNumber) {
          await this.device.releaseInterface(this.controlInterfaceNumber).catch(() => {});
        }
        await this.device.close();
      } catch {}
      this.device = null;
    }
  }
}
