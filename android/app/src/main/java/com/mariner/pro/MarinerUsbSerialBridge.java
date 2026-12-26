package com.mariner.pro;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.util.Base64;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Self-contained Native Android USB-to-Serial Driver Engine.
 * Supports all standard USB-UART / RS485 / RS422 / NMEA 0183 bridge chipsets directly inside the APK:
 *  - WCH / QinHeng: CH340, CH341, CH9102, CH343, CH342, CH344, CH347, CH9101, CH9103, CH9104
 *  - Silicon Labs: CP2101, CP2102, CP2102N, CP2103, CP2104, CP2105, CP2108, CP2109
 *  - FTDI: FT232R, FT232RL, FT232H, FT230X, FT231X, FT234XD, FT2232, FT4232, FT8U232AM
 *  - Prolific: PL2303, PL2303HX, HXA, HXD, TA, RA, SA, EA, GC, GB, GT, GL, GE, GS
 *  - Exar / MaxLinear: XR21V1410, XR21B1411, XR21B1420/22/24
 *  - Cypress / Infineon: CY7C65213, CY7C65215
 *  - MosChip / ASIX: MCS7820, MCS7840, MCS7703
 *  - Standard USB CDC-ACM (Arduino, ESP32, STM32, RP2040, Teensy, u-blox, Microchip, NXP, Nordic, etc.)
 *  - Generic Bulk IN+OUT fallback for OEM/clone MAX485 / RS485 / NMEA converters
 *
 * Fully compliant with Android 12–16 (Samsung One UI 6/7/8) PendingIntent & BroadcastReceiver rules.
 */
public class MarinerUsbSerialBridge {
    private static final String TAG = "MarinerUsbSerial";
    public static final String ACTION_USB_PERMISSION = "com.mariner.pro.USB_PERMISSION";

    // Vendor IDs
    private static final int VID_WCH = 0x1A86;
    private static final int VID_SILABS = 0x10C4;
    private static final int VID_FTDI = 0x0403;
    private static final int VID_PROLIFIC = 0x067B;
    private static final int VID_EXAR = 0x04E2;
    private static final int VID_CYPRESS = 0x04B4;
    private static final int VID_MOSCHIP = 0x9710;
    private static final int VID_ASIX = 0x0B95;
    private static final int VID_ARDUINO = 0x2341;
    private static final int VID_ARDUINO_ORG = 0x2A03;
    private static final int VID_ESPRESSIF = 0x303A;
    private static final int VID_STM = 0x0483;
    private static final int VID_RPI = 0x2E8A;
    private static final int VID_TEENSY = 0x16C0;
    private static final int VID_MICROCHIP = 0x04D8;
    private static final int VID_ATMEL = 0x03EB;
    private static final int VID_NXP = 0x1FC9;
    private static final int VID_NORDIC = 0x1915;
    private static final int VID_UBLOX = 0x1546;
    private static final int VID_QUECTEL = 0x2C7C;
    private static final int VID_SIMCOM = 0x1E0E;
    private static final int VID_MEDIATEK = 0x0E8D;
    private static final int VID_SPARKFUN = 0x1B4F;
    private static final int VID_ADAFRUIT = 0x239A;

    private static final int CH341_BAUDBASE_FACTOR = 1532620800;
    private static final int CH341_BAUDBASE_DIVMAX = 3;

    private enum DriverType {
        CH34X,
        CP210X,
        FTDI,
        PL2303,
        EXAR,
        CDC_ACM,
        GENERIC_BULK
    }

    private final Context context;
    private final WebView webView;
    private final UsbManager usbManager;
    private final ExecutorService writeExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean keepReading = new AtomicBoolean(false);
    private final Object lock = new Object();

    private UsbDevice activeDevice;
    private UsbDeviceConnection activeConnection;
    private final List<UsbInterface> claimedInterfaces = new ArrayList<>();
    private UsbInterface dataInterface;
    private UsbInterface controlInterface;
    private UsbEndpoint endpointIn;
    private UsbEndpoint endpointOut;
    private DriverType activeDriverType = DriverType.GENERIC_BULK;
    private int activeBaudRate = 4800;
    private int controlInterfaceNumber = 0;
    private boolean isPl2303Hxn = false;
    private boolean receiverRegistered = false;
    private Thread readThread;

    // Pending permission request context
    private String pendingDeviceName;
    private int pendingBaudRate = 4800;

    private final BroadcastReceiver usbReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context ctx, Intent intent) {
            if (intent == null || intent.getAction() == null) return;
            String action = intent.getAction();

            if (ACTION_USB_PERMISSION.equals(action)) {
                UsbDevice device = getUsbDeviceExtra(intent);
                boolean granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false);
                if (device == null && pendingDeviceName != null) {
                    device = findDeviceByName(pendingDeviceName);
                }
                if (granted && device != null) {
                    openDeviceAsync(device, pendingBaudRate);
                } else {
                    emitEvent("permission_denied", makeErrorPayload(
                        "USB permission was denied. Please tap OK on the Android USB dialog to connect."
                    ));
                }
            } else if (UsbManager.ACTION_USB_DEVICE_DETACHED.equals(action)) {
                UsbDevice detached = getUsbDeviceExtra(intent);
                boolean wasActive = false;
                synchronized (lock) {
                    if (activeDevice != null && detached != null &&
                        activeDevice.getDeviceName().equals(detached.getDeviceName())) {
                        wasActive = true;
                    }
                }
                if (wasActive) {
                    closeInternal();
                    emitEvent("detached", new JSONObject());
                } else {
                    emitEvent("devices_changed", new JSONObject());
                }
            } else if (UsbManager.ACTION_USB_DEVICE_ATTACHED.equals(action)) {
                UsbDevice attached = getUsbDeviceExtra(intent);
                try {
                    JSONObject payload = new JSONObject();
                    if (attached != null) {
                        payload.put("device", describeDevice(attached));
                    }
                    emitEvent("attached", payload);
                } catch (Exception ignored) {
                    emitEvent("devices_changed", new JSONObject());
                }
            }
        }
    };

    public MarinerUsbSerialBridge(Context context, WebView webView) {
        this.context = context.getApplicationContext();
        this.webView = webView;
        this.usbManager = (UsbManager) this.context.getSystemService(Context.USB_SERVICE);
        registerUsbReceiver();
    }

    private void registerUsbReceiver() {
        if (receiverRegistered) return;
        try {
            IntentFilter filter = new IntentFilter();
            filter.addAction(ACTION_USB_PERMISSION);
            filter.addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED);
            filter.addAction(UsbManager.ACTION_USB_DEVICE_DETACHED);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.registerReceiver(usbReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                context.registerReceiver(usbReceiver, filter);
            }
            receiverRegistered = true;
        } catch (Exception e) {
            Log.e(TAG, "Failed to register USB receiver: " + e.getMessage());
        }
    }

    @SuppressWarnings("deprecation")
    private UsbDevice getUsbDeviceExtra(Intent intent) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice.class);
        }
        return intent.getParcelableExtra(UsbManager.EXTRA_DEVICE);
    }

    @JavascriptInterface
    public boolean isSupported() {
        return usbManager != null;
    }

    @JavascriptInterface
    public String listDevices() {
        JSONArray arr = new JSONArray();
        if (usbManager == null) return arr.toString();

        try {
            HashMap<String, UsbDevice> deviceList = usbManager.getDeviceList();
            if (deviceList == null) return arr.toString();

            for (UsbDevice dev : deviceList.values()) {
                if (isSerialCandidate(dev)) {
                    arr.put(describeDevice(dev));
                }
            }
            // Fallback: if nothing matched known VID/class filters, still expose any Bulk-endpoint device
            if (arr.length() == 0) {
                for (UsbDevice dev : deviceList.values()) {
                    if (hasBulkEndpoint(dev)) {
                        arr.put(describeDevice(dev));
                    }
                }
            }
        } catch (Exception e) {
            Log.e(TAG, "listDevices error: " + e.getMessage());
        }
        return arr.toString();
    }

    @JavascriptInterface
    public String getStatus() {
        JSONObject obj = new JSONObject();
        synchronized (lock) {
            try {
                boolean connected = activeConnection != null && activeDevice != null;
                obj.put("connected", connected);
                obj.put("baudRate", activeBaudRate);
                if (connected) {
                    obj.put("deviceName", activeDevice.getDeviceName());
                    obj.put("driverName", getDriverLabel(activeDevice));
                    obj.put("driverType", activeDriverType.name());
                    obj.put("vendorId", formatHex(activeDevice.getVendorId()));
                    obj.put("productId", formatHex(activeDevice.getProductId()));
                    obj.put("productName", safeStr(activeDevice.getProductName()));
                }
            } catch (Exception ignored) {}
        }
        return obj.toString();
    }

    @JavascriptInterface
    public void requestPermissionAndConnect(String deviceName, int baudRate) {
        if (usbManager == null) {
            emitEvent("error", makeErrorPayload("USB Host service is unavailable on this device."));
            return;
        }
        int safeBaud = baudRate > 0 ? baudRate : 4800;
        UsbDevice device = null;
        if (deviceName != null && !deviceName.trim().isEmpty()) {
            device = findDeviceByName(deviceName.trim());
        }
        if (device == null) {
            List<UsbDevice> candidates = getCandidateDevices();
            if (!candidates.isEmpty()) {
                device = candidates.get(0);
            }
        }
        if (device == null) {
            emitEvent("error", makeErrorPayload("No USB serial converter detected. Check your OTG cable and plug it in securely."));
            return;
        }

        pendingDeviceName = device.getDeviceName();
        pendingBaudRate = safeBaud;

        if (usbManager.hasPermission(device)) {
            openDeviceAsync(device, safeBaud);
            return;
        }

        try {
            // Android 14+ (Samsung One UI 6/7/8) strictly requires explicit Intent with FLAG_MUTABLE!
            Intent permIntent = new Intent(ACTION_USB_PERMISSION);
            permIntent.setPackage(context.getPackageName());
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                flags |= PendingIntent.FLAG_MUTABLE;
            }
            PendingIntent pendingIntent = PendingIntent.getBroadcast(context, 0, permIntent, flags);
            usbManager.requestPermission(device, pendingIntent);
        } catch (Exception e) {
            Log.e(TAG, "requestPermission failed: " + e.getMessage());
            emitEvent("error", makeErrorPayload("Failed to request USB permission: " + e.getMessage()));
        }
    }

    @JavascriptInterface
    public boolean setBaudRate(int baudRate) {
        if (baudRate <= 0) return false;
        synchronized (lock) {
            if (activeConnection == null || activeDevice == null) {
                activeBaudRate = baudRate;
                return false;
            }
            try {
                configureDevice(activeConnection, activeDevice, activeDriverType, baudRate);
                activeBaudRate = baudRate;
                return true;
            } catch (Exception e) {
                Log.w(TAG, "setBaudRate error: " + e.getMessage());
                return false;
            }
        }
    }

    @JavascriptInterface
    public boolean writeText(String text) {
        if (text == null || text.isEmpty()) return false;
        return writeBytesInternal(text.getBytes(StandardCharsets.UTF_8));
    }

    @JavascriptInterface
    public boolean writeBase64(String base64Payload) {
        if (base64Payload == null || base64Payload.isEmpty()) return false;
        try {
            byte[] data = Base64.decode(base64Payload, Base64.DEFAULT);
            return writeBytesInternal(data);
        } catch (Exception e) {
            return false;
        }
    }

    private boolean writeBytesInternal(final byte[] data) {
        if (data == null || data.length == 0) return false;
        final UsbDeviceConnection conn;
        final UsbEndpoint epOut;
        synchronized (lock) {
            conn = activeConnection;
            epOut = endpointOut;
        }
        if (conn == null || epOut == null) return false;

        writeExecutor.execute(() -> {
            try {
                int maxPacket = Math.max(16, Math.min(64, epOut.getMaxPacketSize()));
                int offset = 0;
                while (offset < data.length && keepReading.get()) {
                    int len = Math.min(maxPacket, data.length - offset);
                    byte[] chunk = new byte[len];
                    System.arraycopy(data, offset, chunk, 0, len);
                    int written = conn.bulkTransfer(epOut, chunk, len, 1000);
                    if (written < 0) {
                        Log.w(TAG, "bulkTransfer write returned " + written);
                        break;
                    }
                    offset += len;
                }
            } catch (Exception e) {
                Log.w(TAG, "USB write failed: " + e.getMessage());
            }
        });
        return true;
    }

    @JavascriptInterface
    public void disconnect() {
        closeInternal();
        emitEvent("disconnected", new JSONObject());
    }

    public void handleAttachIntent(Intent intent) {
        if (intent == null) return;
        if (UsbManager.ACTION_USB_DEVICE_ATTACHED.equals(intent.getAction())) {
            UsbDevice dev = getUsbDeviceExtra(intent);
            if (dev != null) {
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("device", describeDevice(dev));
                    emitEvent("attached", payload);
                } catch (Exception ignored) {}
            }
        }
    }

    public void destroy() {
        closeInternal();
        if (receiverRegistered) {
            try {
                context.unregisterReceiver(usbReceiver);
            } catch (Exception ignored) {}
            receiverRegistered = false;
        }
        writeExecutor.shutdownNow();
    }

    private void openDeviceAsync(final UsbDevice device, final int baudRate) {
        new Thread(() -> {
            closeInternal();
            UsbDeviceConnection conn = null;
            try {
                conn = usbManager.openDevice(device);
                if (conn == null) {
                    emitEvent("error", makeErrorPayload(
                        "Android refused to open the USB adapter. Unplug and reconnect the OTG cable, or close any other serial app."
                    ));
                    return;
                }

                DriverType driverType = detectDriverType(device);
                UsbInterface ctrlIface = null;
                UsbInterface dIface = null;
                UsbEndpoint epIn = null;
                UsbEndpoint epOut = null;

                // 1. Try locating CDC control interface (class 0x02) and data interface (class 0x0A)
                for (int i = 0; i < device.getInterfaceCount(); i++) {
                    UsbInterface iface = device.getInterface(i);
                    if (ctrlIface == null && iface.getInterfaceClass() == UsbConstants.USB_CLASS_COMM) {
                        ctrlIface = iface;
                    }
                    if (iface.getInterfaceClass() == UsbConstants.USB_CLASS_CDC_DATA) {
                        UsbEndpoint[] eps = findBulkEndpoints(iface);
                        if (eps[0] != null || eps[1] != null) {
                            dIface = iface;
                            epIn = eps[0];
                            epOut = eps[1];
                        }
                    }
                }

                // 2. Fallback: pick first interface that exposes Bulk IN and/or Bulk OUT endpoints
                if (dIface == null) {
                    for (int i = 0; i < device.getInterfaceCount(); i++) {
                        UsbInterface iface = device.getInterface(i);
                        UsbEndpoint[] eps = findBulkEndpoints(iface);
                        if (eps[0] != null && eps[1] != null) {
                            dIface = iface;
                            epIn = eps[0];
                            epOut = eps[1];
                            break;
                        }
                    }
                }
                if (dIface == null) {
                    for (int i = 0; i < device.getInterfaceCount(); i++) {
                        UsbInterface iface = device.getInterface(i);
                        UsbEndpoint[] eps = findBulkEndpoints(iface);
                        if (eps[0] != null || eps[1] != null) {
                            dIface = iface;
                            epIn = eps[0];
                            epOut = eps[1];
                            break;
                        }
                    }
                }

                if (dIface == null) {
                    conn.close();
                    emitEvent("error", makeErrorPayload("Selected USB device does not expose serial data endpoints."));
                    return;
                }

                // Switch WCH CH343 / CH9102 / CH347 in CDC mode to CDC_ACM when USB class is COMM/CDC_DATA
                if (driverType == DriverType.CH34X &&
                    (ctrlIface != null || dIface.getInterfaceClass() == UsbConstants.USB_CLASS_CDC_DATA)) {
                    int pid = device.getProductId();
                    if (pid == 0x55D3 || pid == 0x55D4 || pid == 0x55D5 || pid == 0x55D2 ||
                        pid == 0x55D8 || pid == 0x55DB || pid == 0x55DC || pid == 0x55DD) {
                        driverType = DriverType.CDC_ACM;
                    }
                }

                List<UsbInterface> claimed = new ArrayList<>();
                if (ctrlIface != null && ctrlIface.getId() != dIface.getId()) {
                    if (conn.claimInterface(ctrlIface, true)) {
                        claimed.add(ctrlIface);
                    }
                }
                if (!conn.claimInterface(dIface, true)) {
                    for (UsbInterface ci : claimed) {
                        try { conn.releaseInterface(ci); } catch (Exception ignored) {}
                    }
                    conn.close();
                    emitEvent("error", makeErrorPayload("Could not claim USB interface. Another app may be using this adapter."));
                    return;
                }
                claimed.add(dIface);

                int ctrlNum = ctrlIface != null ? ctrlIface.getId() : dIface.getId();
                boolean pl2303Hxn = isPl2303HxnDevice(device, conn);

                synchronized (lock) {
                    activeDevice = device;
                    activeConnection = conn;
                    claimedInterfaces.clear();
                    claimedInterfaces.addAll(claimed);
                    controlInterface = ctrlIface;
                    dataInterface = dIface;
                    endpointIn = epIn;
                    endpointOut = epOut;
                    activeDriverType = driverType;
                    activeBaudRate = baudRate;
                    controlInterfaceNumber = ctrlNum;
                    isPl2303Hxn = pl2303Hxn;
                }

                // Run chipset-specific UART initialization & baud rate setup
                configureDevice(conn, device, driverType, baudRate);

                // Start background Bulk IN read loop
                startReadLoop();

                JSONObject payload = new JSONObject();
                payload.put("deviceName", device.getDeviceName());
                payload.put("driverName", getDriverLabel(device));
                payload.put("driverType", driverType.name());
                payload.put("vendorId", formatHex(device.getVendorId()));
                payload.put("productId", formatHex(device.getProductId()));
                payload.put("productName", safeStr(device.getProductName()));
                payload.put("baudRate", baudRate);
                emitEvent("connected", payload);
            } catch (Exception e) {
                Log.e(TAG, "openDevice error: " + e.getMessage(), e);
                if (conn != null) {
                    try { conn.close(); } catch (Exception ignored) {}
                }
                closeInternal();
                emitEvent("error", makeErrorPayload("Failed to initialize USB converter: " + e.getMessage()));
            }
        }, "MarinerUsbOpenThread").start();
    }

    private void configureDevice(UsbDeviceConnection conn, UsbDevice device, DriverType type, int baudRate) {
        switch (type) {
            case CH34X:
                initCh34x(conn, baudRate);
                break;
            case CP210X:
                initCp210x(conn, baudRate, controlInterfaceNumber);
                break;
            case FTDI:
                initFtdi(conn, baudRate, controlInterfaceNumber + 1);
                break;
            case PL2303:
                initPl2303(conn, baudRate, controlInterfaceNumber, isPl2303Hxn);
                break;
            case EXAR:
                initExar(conn, baudRate, controlInterfaceNumber);
                break;
            case CDC_ACM:
                initCdcAcm(conn, baudRate, controlInterfaceNumber);
                break;
            case GENERIC_BULK:
            default:
                initCdcAcm(conn, baudRate, controlInterfaceNumber);
                break;
        }
    }

    // --- WCH CH340 / CH341 / CH9102 ---
    private void initCh34x(UsbDeviceConnection conn, int baudRate) {
        // Basic init handshake
        conn.controlTransfer(0x40, 0xA1, 0x0000, 0x0000, null, 0, 1000);
        byte[] buf = new byte[2];
        conn.controlTransfer(0xC0, 0x5F, 0x0000, 0x0000, buf, 2, 1000);
        conn.controlTransfer(0x40, 0x9A, 0x1312, 0xD982, null, 0, 1000);
        conn.controlTransfer(0x40, 0x9A, 0x0F2C, 0x0004, null, 0, 1000);
        conn.controlTransfer(0xC0, 0x95, 0x2518, 0x0000, buf, 2, 1000);
        conn.controlTransfer(0x40, 0x9A, 0x2518, 0x00C3, null, 0, 1000); // 8N1
        conn.controlTransfer(0xC0, 0x95, 0x0706, 0x0000, buf, 2, 1000);
        conn.controlTransfer(0x40, 0xA1, 0x501F, 0xD90A, null, 0, 1000);

        // Accurate dynamic CH340/CH341 baud rate factor calculation
        long factor = CH341_BAUDBASE_FACTOR / Math.max(300, baudRate);
        int divisor = CH341_BAUDBASE_DIVMAX;
        while (factor > 0xFFF0 && divisor > 0) {
            factor >>= 3;
            divisor--;
        }
        if (factor > 0xFFF0) {
            factor = 0xFFF0;
        }
        factor = 0x10000 - factor;
        int reg1312 = (int) ((factor & 0xFF00) | divisor);
        int reg0f2c = (int) (factor & 0x00FF);

        conn.controlTransfer(0x40, 0x9A, 0x1312, reg1312, null, 0, 1000);
        conn.controlTransfer(0x40, 0x9A, 0x0F2C, reg0f2c, null, 0, 1000);
        // Set 8N1 LCR (RX+TX enabled = 0xC0 | 0x03 = 0xC3)
        conn.controlTransfer(0x40, 0x9A, 0x2518, 0x00C3, null, 0, 1000);
        // Assert DTR=1, RTS=1 (active-low: ~0x60 & 0xFF = 0x9F)
        conn.controlTransfer(0x40, 0xA4, 0x009F, 0x0000, null, 0, 1000);
    }

    // --- Silicon Labs CP2101 / CP2102 / CP2102N / CP2104 / CP2105 / CP2108 ---
    private void initCp210x(UsbDeviceConnection conn, int baudRate, int ifaceNum) {
        // IFC_ENABLE
        conn.controlTransfer(0x41, 0x00, 0x0001, ifaceNum, null, 0, 1000);
        // SET_LINE_CTL: 8 data bits (0x0800), no parity (0x0000), 1 stop bit (0x0000)
        conn.controlTransfer(0x41, 0x03, 0x0800, ifaceNum, null, 0, 1000);
        // SET_BAUDRATE (4-byte little-endian uint32)
        byte[] baudBytes = new byte[] {
            (byte) (baudRate & 0xFF),
            (byte) ((baudRate >> 8) & 0xFF),
            (byte) ((baudRate >> 16) & 0xFF),
            (byte) ((baudRate >> 24) & 0xFF)
        };
        conn.controlTransfer(0x41, 0x1E, 0x0000, ifaceNum, baudBytes, 4, 1000);
        // SET_MHS: assert DTR=1 (0x01 | 0x0100) and RTS=1 (0x02 | 0x0200)
        conn.controlTransfer(0x41, 0x07, 0x0303, ifaceNum, null, 0, 1000);
        // PURGE TX/RX FIFOs
        conn.controlTransfer(0x41, 0x12, 0x000F, ifaceNum, null, 0, 1000);
    }

    // --- FTDI FT232R / FT232H / FT230X / FT231X / FT2232 / FT4232 ---
    private void initFtdi(UsbDeviceConnection conn, int baudRate, int portIndex) {
        // SIO_RESET
        conn.controlTransfer(0x40, 0x00, 0x0000, portIndex, null, 0, 1000);
        // Purge RX (1) and TX (2)
        conn.controlTransfer(0x40, 0x00, 0x0001, portIndex, null, 0, 1000);
        conn.controlTransfer(0x40, 0x00, 0x0002, portIndex, null, 0, 1000);

        // Accurate 3MHz fractional baud rate divisor calculation
        final int[] fracCode = new int[] { 0, 3, 2, 4, 1, 5, 6, 7 };
        int divisor8 = Math.max(8, Math.round((3000000f * 8f) / Math.max(300, baudRate)));
        int subDiv = fracCode[divisor8 & 0x07];
        int encoded = (divisor8 >> 3) | (subDiv << 14);
        int value = encoded & 0xFFFF;
        int index = ((encoded >> 8) & 0xFF00) | (portIndex & 0xFF);
        if (divisor8 == 8) {
            value = 0;
            index = portIndex & 0xFF;
        }
        conn.controlTransfer(0x40, 0x03, value, index, null, 0, 1000);

        // SET_DATA: 8 data bits, no parity, 1 stop bit
        conn.controlTransfer(0x40, 0x04, 0x0008, portIndex, null, 0, 1000);
        // SET_FLOW_CTRL: None
        conn.controlTransfer(0x40, 0x02, 0x0000, portIndex, null, 0, 1000);
        // SET_MODEM_CTRL: DTR=1 (0x0101), RTS=1 (0x0202)
        conn.controlTransfer(0x40, 0x01, 0x0303, portIndex, null, 0, 1000);
    }

    // --- Prolific PL2303 (Legacy HX/TA/RA + New HX-N/GC/GT/GL/GE/GS) ---
    private boolean isPl2303HxnDevice(UsbDevice device, UsbDeviceConnection conn) {
        if (device.getVendorId() != VID_PROLIFIC) return false;
        int pid = device.getProductId();
        if (pid == 0x23A3 || pid == 0x23B3 || pid == 0x23C3 ||
            pid == 0x23D3 || pid == 0x23E3 || pid == 0x23F3) {
            return true;
        }
        byte[] buf = new byte[1];
        int res = conn.controlTransfer(0xC0, 0x81, 0x0080, 0x0000, buf, 1, 500);
        // On PL2303HXN/GC, vendor read 0x81/0x0080 succeeds; on legacy HX/TA/RA it fails (STALL/-1)
        return res >= 0;
    }

    private void initPl2303(UsbDeviceConnection conn, int baudRate, int ifaceNum, boolean hxn) {
        if (hxn) {
            // Reset HX-N/GC buffers
            conn.controlTransfer(0x40, 0x80, 0x0007, 0x0000, null, 0, 1000);
            // Set default flow control off
            conn.controlTransfer(0x40, 0x80, 0x000A, 0x0000, null, 0, 1000);
        } else {
            // Classic PL2303 HX/HXD/TA handshake sequence
            byte[] buf = new byte[1];
            conn.controlTransfer(0xC0, 0x01, 0x8484, 0x0000, buf, 1, 1000);
            conn.controlTransfer(0x40, 0x01, 0x0404, 0x0000, null, 0, 1000);
            conn.controlTransfer(0xC0, 0x01, 0x8484, 0x0000, buf, 1, 1000);
            conn.controlTransfer(0xC0, 0x01, 0x8383, 0x0000, buf, 1, 1000);
            conn.controlTransfer(0xC0, 0x01, 0x8484, 0x0000, buf, 1, 1000);
            conn.controlTransfer(0x40, 0x01, 0x0404, 0x0001, null, 0, 1000);
            conn.controlTransfer(0xC0, 0x01, 0x8484, 0x0000, buf, 1, 1000);
            conn.controlTransfer(0xC0, 0x01, 0x8383, 0x0000, buf, 1, 1000);
            conn.controlTransfer(0x40, 0x01, 0x0000, 0x0001, null, 0, 1000);
            conn.controlTransfer(0x40, 0x01, 0x0001, 0x0000, null, 0, 1000);
            conn.controlTransfer(0x40, 0x01, 0x0002, 0x0044, null, 0, 1000);
            // Reset downstream & upstream pipes
            conn.controlTransfer(0x40, 0x01, 0x0008, 0x0000, null, 0, 1000);
            conn.controlTransfer(0x40, 0x01, 0x0009, 0x0000, null, 0, 1000);
        }
        // Standard CDC-ACM line coding & DTR/RTS
        initCdcAcm(conn, baudRate, ifaceNum);
    }

    // --- Exar / MaxLinear XR21V1410 / XR21B1411 / XR21B1420 ---
    private void initExar(UsbDeviceConnection conn, int baudRate, int ifaceNum) {
        initCdcAcm(conn, baudRate, ifaceNum);
        // Enable UART TX/RX fallback (XR21B1411)
        conn.controlTransfer(0x40, 0x00, 0x0003, 0x0800 | (ifaceNum & 0xFF), null, 0, 1000);
    }

    // --- Standard USB CDC-ACM (Arduino, ESP32, STM32, RP2040, u-blox, Cypress, Generic) ---
    private void initCdcAcm(UsbDeviceConnection conn, int baudRate, int ifaceNum) {
        byte[] lineCoding = new byte[] {
            (byte) (baudRate & 0xFF),
            (byte) ((baudRate >> 8) & 0xFF),
            (byte) ((baudRate >> 16) & 0xFF),
            (byte) ((baudRate >> 24) & 0xFF),
            0x00, // 1 stop bit
            0x00, // no parity
            0x08  // 8 data bits
        };
        // SET_LINE_CODING (0x20)
        conn.controlTransfer(0x21, 0x20, 0x0000, ifaceNum, lineCoding, lineCoding.length, 1000);
        // SET_CONTROL_LINE_STATE (0x22): DTR=1 | RTS=1 = 0x03
        conn.controlTransfer(0x21, 0x22, 0x0003, ifaceNum, null, 0, 1000);
    }

    private void startReadLoop() {
        final UsbDeviceConnection conn;
        final UsbEndpoint epIn;
        final DriverType driverType;
        synchronized (lock) {
            conn = activeConnection;
            epIn = endpointIn;
            driverType = activeDriverType;
        }
        if (conn == null || epIn == null) return;

        keepReading.set(true);
        readThread = new Thread(() -> {
            byte[] buffer = new byte[Math.max(64, epIn.getMaxPacketSize())];
            while (keepReading.get()) {
                int read;
                try {
                    read = conn.bulkTransfer(epIn, buffer, buffer.length, 250);
                } catch (Exception e) {
                    if (!keepReading.get()) break;
                    try { Thread.sleep(50); } catch (InterruptedException ignored) { break; }
                    continue;
                }

                if (read > 0) {
                    int startOffset = 0;
                    // FTDI prepends 2 modem-status bytes to every 64-byte USB packet!
                    if (driverType == DriverType.FTDI) {
                        if (read <= 2) {
                            continue;
                        }
                        byte[] stripped = stripFtdiHeaders(buffer, read, Math.max(64, epIn.getMaxPacketSize()));
                        if (stripped.length == 0) continue;
                        emitDataBytes(stripped, stripped.length);
                    } else {
                        emitDataBytes(buffer, read - startOffset);
                    }
                }
            }
        }, "MarinerUsbReadThread");
        readThread.setDaemon(true);
        readThread.start();
    }

    private byte[] stripFtdiHeaders(byte[] raw, int length, int packetSize) {
        int outCap = length;
        byte[] out = new byte[outCap];
        int outPos = 0;
        int pos = 0;
        while (pos < length) {
            int chunkEnd = Math.min(length, pos + packetSize);
            int payloadStart = pos + 2;
            if (payloadStart < chunkEnd) {
                int payloadLen = chunkEnd - payloadStart;
                System.arraycopy(raw, payloadStart, out, outPos, payloadLen);
                outPos += payloadLen;
            }
            pos = chunkEnd;
        }
        if (outPos == out.length) return out;
        byte[] trimmed = new byte[outPos];
        System.arraycopy(out, 0, trimmed, 0, outPos);
        return trimmed;
    }

    private void emitDataBytes(byte[] buffer, int length) {
        if (length <= 0) return;
        try {
            String b64 = Base64.encodeToString(buffer, 0, length, Base64.NO_WRAP);
            JSONObject obj = new JSONObject();
            obj.put("b64", b64);
            emitEvent("data", obj);
        } catch (Exception ignored) {}
    }

    private void closeInternal() {
        keepReading.set(false);
        Thread rt = readThread;
        readThread = null;
        if (rt != null) {
            try {
                rt.interrupt();
                rt.join(350);
            } catch (Exception ignored) {}
        }

        synchronized (lock) {
            if (activeConnection != null) {
                for (UsbInterface iface : claimedInterfaces) {
                    try {
                        activeConnection.releaseInterface(iface);
                    } catch (Exception ignored) {}
                }
                try {
                    activeConnection.close();
                } catch (Exception ignored) {}
            }
            claimedInterfaces.clear();
            activeConnection = null;
            activeDevice = null;
            dataInterface = null;
            controlInterface = null;
            endpointIn = null;
            endpointOut = null;
        }
    }

    private UsbEndpoint[] findBulkEndpoints(UsbInterface iface) {
        UsbEndpoint in = null;
        UsbEndpoint out = null;
        for (int i = 0; i < iface.getEndpointCount(); i++) {
            UsbEndpoint ep = iface.getEndpoint(i);
            if (ep.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK) {
                if (ep.getDirection() == UsbConstants.USB_DIR_IN && in == null) {
                    in = ep;
                } else if (ep.getDirection() == UsbConstants.USB_DIR_OUT && out == null) {
                    out = ep;
                }
            }
        }
        return new UsbEndpoint[] { in, out };
    }

    private UsbDevice findDeviceByName(String name) {
        if (usbManager == null || name == null) return null;
        Map<String, UsbDevice> list = usbManager.getDeviceList();
        if (list == null) return null;
        return list.get(name);
    }

    private List<UsbDevice> getCandidateDevices() {
        List<UsbDevice> res = new ArrayList<>();
        if (usbManager == null) return res;
        Map<String, UsbDevice> list = usbManager.getDeviceList();
        if (list == null) return res;
        for (UsbDevice dev : list.values()) {
            if (isSerialCandidate(dev)) res.add(dev);
        }
        if (res.isEmpty()) {
            for (UsbDevice dev : list.values()) {
                if (hasBulkEndpoint(dev)) res.add(dev);
            }
        }
        return res;
    }

    private boolean isSerialCandidate(UsbDevice dev) {
        int vid = dev.getVendorId();
        if (vid == VID_WCH || vid == VID_SILABS || vid == VID_FTDI || vid == VID_PROLIFIC ||
            vid == VID_EXAR || vid == VID_CYPRESS || vid == VID_MOSCHIP || vid == VID_ASIX ||
            vid == VID_ARDUINO || vid == VID_ARDUINO_ORG || vid == VID_ESPRESSIF ||
            vid == VID_STM || vid == VID_RPI || vid == VID_TEENSY || vid == VID_MICROCHIP ||
            vid == VID_ATMEL || vid == VID_NXP || vid == VID_NORDIC || vid == VID_UBLOX ||
            vid == VID_QUECTEL || vid == VID_SIMCOM || vid == VID_MEDIATEK ||
            vid == VID_SPARKFUN || vid == VID_ADAFRUIT) {
            return true;
        }
        if (dev.getDeviceClass() == UsbConstants.USB_CLASS_COMM) {
            return true;
        }
        for (int i = 0; i < dev.getInterfaceCount(); i++) {
            UsbInterface iface = dev.getInterface(i);
            if (iface.getInterfaceClass() == UsbConstants.USB_CLASS_COMM ||
                iface.getInterfaceClass() == UsbConstants.USB_CLASS_CDC_DATA) {
                return true;
            }
        }
        return false;
    }

    private boolean hasBulkEndpoint(UsbDevice dev) {
        for (int i = 0; i < dev.getInterfaceCount(); i++) {
            UsbEndpoint[] eps = findBulkEndpoints(dev.getInterface(i));
            if (eps[0] != null || eps[1] != null) return true;
        }
        return false;
    }

    private DriverType detectDriverType(UsbDevice dev) {
        int vid = dev.getVendorId();
        if (vid == VID_WCH) return DriverType.CH34X;
        if (vid == VID_SILABS) return DriverType.CP210X;
        if (vid == VID_FTDI) return DriverType.FTDI;
        if (vid == VID_PROLIFIC) return DriverType.PL2303;
        if (vid == VID_EXAR) return DriverType.EXAR;
        if (vid == VID_ARDUINO || vid == VID_ARDUINO_ORG || vid == VID_ESPRESSIF ||
            vid == VID_STM || vid == VID_RPI || vid == VID_TEENSY || vid == VID_MICROCHIP ||
            vid == VID_ATMEL || vid == VID_NXP || vid == VID_NORDIC || vid == VID_UBLOX ||
            vid == VID_CYPRESS || vid == VID_QUECTEL || vid == VID_SIMCOM ||
            vid == VID_MEDIATEK || vid == VID_SPARKFUN || vid == VID_ADAFRUIT ||
            vid == VID_MOSCHIP || vid == VID_ASIX) {
            return DriverType.CDC_ACM;
        }
        for (int i = 0; i < dev.getInterfaceCount(); i++) {
            if (dev.getInterface(i).getInterfaceClass() == UsbConstants.USB_CLASS_COMM) {
                return DriverType.CDC_ACM;
            }
        }
        return DriverType.GENERIC_BULK;
    }

    private String getDriverLabel(UsbDevice dev) {
        int vid = dev.getVendorId();
        int pid = dev.getProductId();
        switch (vid) {
            case VID_WCH:
                if (pid == 0x55D4) return "WCH CH9102";
                if (pid == 0x55D3) return "WCH CH343";
                if (pid == 0x55D5) return "WCH CH344";
                if (pid == 0x55D2) return "WCH CH342";
                if (pid == 0x55DA || pid == 0x55DB || pid == 0x55DC || pid == 0x55DD) return "WCH CH347";
                if (pid == 0x5523) return "WCH CH341";
                return "WCH CH340/CH341";
            case VID_SILABS:
                if (pid == 0xEA70) return "Silicon Labs CP2105";
                if (pid == 0xEA71) return "Silicon Labs CP2108";
                return "Silicon Labs CP210x";
            case VID_FTDI:
                if (pid == 0x6010) return "FTDI FT2232";
                if (pid == 0x6011) return "FTDI FT4232";
                if (pid == 0x6014) return "FTDI FT232H";
                if (pid == 0x6015) return "FTDI FT230X/231X";
                return "FTDI FT232R/USB-UART";
            case VID_PROLIFIC:
                if (pid == 0x23A3 || pid == 0x23B3 || pid == 0x23C3 ||
                    pid == 0x23D3 || pid == 0x23E3 || pid == 0x23F3) {
                    return "Prolific PL2303HXN/GC";
                }
                return "Prolific PL2303";
            case VID_EXAR:
                return "Exar / MaxLinear XR21x";
            case VID_CYPRESS:
                return "Cypress / Infineon Serial";
            case VID_MOSCHIP:
            case VID_ASIX:
                return "MosChip / ASIX Serial";
            case VID_ARDUINO:
            case VID_ARDUINO_ORG:
                return "Arduino CDC-ACM";
            case VID_ESPRESSIF:
                return "Espressif ESP32 Serial";
            case VID_STM:
                return "STM32 Virtual COM";
            case VID_RPI:
                return "Raspberry Pi RP2040";
            case VID_TEENSY:
                return "Teensy USB Serial";
            case VID_UBLOX:
                return "u-blox GNSS Serial";
            case VID_MICROCHIP:
            case VID_ATMEL:
                return "Microchip / Atmel CDC";
            case VID_NXP:
                return "NXP USB Serial";
            case VID_NORDIC:
                return "Nordic nRF Serial";
            case VID_QUECTEL:
            case VID_SIMCOM:
            case VID_MEDIATEK:
                return "GNSS / Modem Serial";
            default:
                if (detectDriverType(dev) == DriverType.CDC_ACM) {
                    return "USB CDC-ACM Serial";
                }
                return "Generic USB-UART/RS485";
        }
    }

    private JSONObject describeDevice(UsbDevice dev) throws Exception {
        JSONObject obj = new JSONObject();
        obj.put("deviceName", dev.getDeviceName());
        obj.put("vendorId", formatHex(dev.getVendorId()));
        obj.put("productId", formatHex(dev.getProductId()));
        obj.put("driverName", getDriverLabel(dev));
        obj.put("driverType", detectDriverType(dev).name());
        obj.put("productName", safeStr(dev.getProductName()));
        obj.put("manufacturerName", safeStr(dev.getManufacturerName()));
        obj.put("hasPermission", usbManager != null && usbManager.hasPermission(dev));
        return obj;
    }

    private JSONObject makeErrorPayload(String message) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("message", message);
        } catch (Exception ignored) {}
        return obj;
    }

    private String formatHex(int value) {
        return String.format("0x%04X", value & 0xFFFF);
    }

    private String safeStr(String s) {
        return s != null ? s.trim() : "";
    }

    private void emitEvent(final String eventName, final JSONObject payload) {
        if (webView == null) return;
        try {
            JSONObject envelope = new JSONObject();
            envelope.put("event", eventName);
            envelope.put("payload", payload != null ? payload : new JSONObject());
            final String json = envelope.toString();
            webView.post(() -> {
                try {
                    webView.evaluateJavascript(
                        "if(typeof window.__onMarinerUsbEvent==='function'){window.__onMarinerUsbEvent(" + json + ");}",
                        null
                    );
                } catch (Exception ignored) {}
            });
        } catch (Exception ignored) {}
    }
}
