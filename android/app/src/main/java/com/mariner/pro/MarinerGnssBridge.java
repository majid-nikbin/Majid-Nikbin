package com.mariner.pro;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.GnssStatus;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.location.OnNmeaMessageListener;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import androidx.core.content.ContextCompat;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Native Android GNSS Constellation, NMEA & Hardware Telemetry Bridge.
 * Provides real GnssStatus satellite arrays (GPS, GLONASS, Galileo, BeiDou, QZSS, SBAS),
 * NMEA PDOP/HDOP/VDOP & constellation-specific fixes, Magnetometer (uT),
 * Linear Acceleration (g), Ambient Light (lux), and Battery Voltage/Temperature.
 */
public class MarinerGnssBridge implements SensorEventListener {
    private final Context context;
    private final Handler mainHandler;
    private final LocationManager locationManager;
    private final SensorManager sensorManager;

    private boolean isTracking = false;
    private GnssStatus.Callback gnssStatusCallback;
    private OnNmeaMessageListener nmeaMessageListener;
    private LocationListener locationListener;

    // Latest GNSS satellite snapshot
    private JSONArray latestSatellites = new JSONArray();
    private final Object lock = new Object();

    // Latest Location & DOP
    private double lastLat = Double.NaN;
    private double lastLon = Double.NaN;
    private double lastAltMsl = Double.NaN;
    private double lastAltEllipsoid = Double.NaN;
    private float lastSpeedMs = 0f;
    private float lastBearing = Float.NaN;
    private float lastAccuracyM = Float.NaN;
    private long lastFixTimeMs = 0L;

    private double lastPdop = Double.NaN;
    private double lastHdop = Double.NaN;
    private double lastVdop = Double.NaN;

    // Per-constellation NMEA GGA/RMC fixes if emitted by chipset (GP, GA, GB/BD, GL)
    private final Map<String, JSONObject> constellationFixes = new HashMap<>();
    private final Set<String> observedConstellations = new HashSet<>();

    // Hardware Sensors
    private float magTotalUt = 0f;
    private float magHorizUt = 0f;
    private float accelNetG = 0f;
    private float lightLux = 0f;
    private boolean hasMagSensor = false;
    private boolean hasLightSensor = false;

    public MarinerGnssBridge(Context context) {
        this.context = context.getApplicationContext();
        this.mainHandler = new Handler(Looper.getMainLooper());
        this.locationManager = (LocationManager) this.context.getSystemService(Context.LOCATION_SERVICE);
        this.sensorManager = (SensorManager) this.context.getSystemService(Context.SENSOR_SERVICE);
    }

    @JavascriptInterface
    public boolean isNativeGnssSupported() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && locationManager != null;
    }

    @JavascriptInterface
    public boolean startGnssTracking() {
        if (isTracking) return true;

        mainHandler.post(() -> {
            if (isTracking) return;
            registerSensors();

            boolean hasLocationPerm = ContextCompat.checkSelfPermission(
                context, Manifest.permission.ACCESS_FINE_LOCATION
            ) == PackageManager.PERMISSION_GRANTED;

            if (!hasLocationPerm || locationManager == null) {
                isTracking = true;
                return;
            }

            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    gnssStatusCallback = new GnssStatus.Callback() {
                        @Override
                        public void onSatelliteStatusChanged(GnssStatus status) {
                            parseGnssStatus(status);
                        }
                    };
                    locationManager.registerGnssStatusCallback(gnssStatusCallback, mainHandler);

                    nmeaMessageListener = (message, timestamp) -> parseNmeaMessage(message, timestamp);
                    locationManager.addNmeaListener(nmeaMessageListener, mainHandler);
                }

                locationListener = new LocationListener() {
                    @Override
                    public void onLocationChanged(Location loc) {
                        synchronized (lock) {
                            lastLat = loc.getLatitude();
                            lastLon = loc.getLongitude();
                            if (loc.hasAltitude()) lastAltEllipsoid = loc.getAltitude();
                            if (loc.hasSpeed()) lastSpeedMs = loc.getSpeed();
                            if (loc.hasBearing()) lastBearing = loc.getBearing();
                            if (loc.hasAccuracy()) lastAccuracyM = loc.getAccuracy();
                            lastFixTimeMs = loc.getTime() > 0 ? loc.getTime() : System.currentTimeMillis();
                        }
                    }

                    @Override
                    public void onStatusChanged(String provider, int status, Bundle extras) {}

                    @Override
                    public void onProviderEnabled(String provider) {}

                    @Override
                    public void onProviderDisabled(String provider) {}
                };

                if (locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                    locationManager.requestLocationUpdates(
                        LocationManager.GPS_PROVIDER, 1000L, 0f, locationListener, mainHandler.getLooper()
                    );
                }
            } catch (Exception ignored) {}

            isTracking = true;
        });

        return true;
    }

    @JavascriptInterface
    public void stopGnssTracking() {
        mainHandler.post(() -> {
            unregisterSensors();
            if (locationManager != null) {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                        if (gnssStatusCallback != null) {
                            locationManager.unregisterGnssStatusCallback(gnssStatusCallback);
                        }
                        if (nmeaMessageListener != null) {
                            locationManager.removeNmeaListener(nmeaMessageListener);
                        }
                    }
                    if (locationListener != null) {
                        locationManager.removeUpdates(locationListener);
                    }
                } catch (Exception ignored) {}
            }
            isTracking = false;
        });
    }

    private void registerSensors() {
        if (sensorManager == null) return;
        try {
            Sensor mag = sensorManager.getDefaultSensor(Sensor.TYPE_MAGNETIC_FIELD);
            if (mag != null) {
                hasMagSensor = true;
                sensorManager.registerListener(this, mag, SensorManager.SENSOR_DELAY_UI);
            }
            Sensor linAccel = sensorManager.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION);
            if (linAccel != null) {
                sensorManager.registerListener(this, linAccel, SensorManager.SENSOR_DELAY_UI);
            }
            Sensor light = sensorManager.getDefaultSensor(Sensor.TYPE_LIGHT);
            if (light != null) {
                hasLightSensor = true;
                sensorManager.registerListener(this, light, SensorManager.SENSOR_DELAY_UI);
            }
        } catch (Exception ignored) {}
    }

    private void unregisterSensors() {
        if (sensorManager == null) return;
        try {
            sensorManager.unregisterListener(this);
        } catch (Exception ignored) {}
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (event == null || event.values == null) return;
        int type = event.sensor.getType();
        if (type == Sensor.TYPE_MAGNETIC_FIELD && event.values.length >= 3) {
            float x = event.values[0];
            float y = event.values[1];
            float z = event.values[2];
            float horiz = (float) Math.sqrt(x * x + y * y);
            float total = (float) Math.sqrt(x * x + y * y + z * z);
            synchronized (lock) {
                magHorizUt = horiz;
                magTotalUt = total;
            }
        } else if (type == Sensor.TYPE_LINEAR_ACCELERATION && event.values.length >= 3) {
            float x = event.values[0];
            float y = event.values[1];
            float z = event.values[2];
            float mag = (float) Math.sqrt(x * x + y * y + z * z);
            synchronized (lock) {
                accelNetG = mag / 9.80665f;
            }
        } else if (type == Sensor.TYPE_LIGHT && event.values.length >= 1) {
            synchronized (lock) {
                lightLux = event.values[0];
            }
        }
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {}

    private void parseGnssStatus(GnssStatus status) {
        if (status == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return;
        try {
            int count = status.getSatelliteCount();
            JSONArray arr = new JSONArray();
            for (int i = 0; i < count; i++) {
                int cType = status.getConstellationType(i);
                String constellation = mapConstellation(cType);
                int svid = status.getSvid(i);
                float azimuth = status.getAzimuthDegrees(i);
                float elevation = status.getElevationDegrees(i);
                float cn0 = status.getCn0DbHz(i);
                boolean used = status.usedInFix(i);
                boolean eph = status.hasEphemerisData(i);
                boolean alm = status.hasAlmanacData(i);

                String band = inferDefaultBand(constellation);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && status.hasCarrierFrequencyHz(i)) {
                    band = mapCarrierBand(constellation, status.getCarrierFrequencyHz(i));
                }

                JSONObject sat = new JSONObject();
                sat.put("svid", svid);
                sat.put("constellation", constellation);
                sat.put("azimuth", Math.round(azimuth * 10.0) / 10.0);
                sat.put("elevation", Math.round(elevation * 10.0) / 10.0);
                sat.put("cn0", Math.round(cn0 * 10.0) / 10.0);
                sat.put("usedInFix", used);
                sat.put("hasEphemeris", eph);
                sat.put("hasAlmanac", alm);
                sat.put("band", band);
                arr.put(sat);
            }
            synchronized (lock) {
                latestSatellites = arr;
                for (int i = 0; i < count; i++) {
                    String modeKey = normalizeConstellationMode(mapConstellation(status.getConstellationType(i)));
                    if (modeKey != null) {
                        observedConstellations.add(modeKey);
                    }
                }
            }
        } catch (Exception ignored) {}
    }

    private String normalizeConstellationMode(String constellation) {
        if ("GPS".equals(constellation)) return "GPS";
        if ("GALILEO".equals(constellation)) return "GAL";
        if ("BEIDOU".equals(constellation)) return "BEIDOU";
        if ("GLONASS".equals(constellation)) return "GLONASS";
        return null;
    }

    private String mapConstellation(int cType) {
        switch (cType) {
            case GnssStatus.CONSTELLATION_GPS: return "GPS";
            case GnssStatus.CONSTELLATION_SBAS: return "SBAS";
            case GnssStatus.CONSTELLATION_GLONASS: return "GLONASS";
            case GnssStatus.CONSTELLATION_QZSS: return "QZSS";
            case GnssStatus.CONSTELLATION_BEIDOU: return "BEIDOU";
            case GnssStatus.CONSTELLATION_GALILEO: return "GALILEO";
            case 7: return "IRNSS";
            default: return "UNKNOWN";
        }
    }

    private String inferDefaultBand(String constellation) {
        switch (constellation) {
            case "GALILEO": return "E1";
            case "BEIDOU": return "B1";
            case "GLONASS": return "G1";
            default: return "L1";
        }
    }

    private String mapCarrierBand(String constellation, float freqHz) {
        double mhz = freqHz / 1_000_000.0;
        if ("GPS".equals(constellation) || "QZSS".equals(constellation) || "SBAS".equals(constellation)) {
            if (mhz > 1550) return "L1";
            if (mhz > 1200 && mhz < 1260) return "L2";
            if (mhz >= 1150 && mhz <= 1200) return "L5";
        } else if ("GALILEO".equals(constellation)) {
            if (mhz > 1550) return "E1";
            if (mhz >= 1150 && mhz <= 1200) return "E5a";
            if (mhz > 1200 && mhz < 1300) return "E5b";
        } else if ("BEIDOU".equals(constellation)) {
            if (mhz > 1540) return "B1";
            if (mhz >= 1250 && mhz <= 1300) return "B3";
            if (mhz >= 1150 && mhz <= 1220) return "B2a";
        } else if ("GLONASS".equals(constellation)) {
            if (mhz > 1580) return "G1";
            if (mhz > 1230 && mhz < 1270) return "G2";
            if (mhz >= 1190 && mhz <= 1220) return "G3";
        }
        return inferDefaultBand(constellation);
    }

    private void parseNmeaMessage(String raw, long timestamp) {
        if (raw == null || !raw.startsWith("$")) return;
        try {
            int starIdx = raw.indexOf('*');
            String body = starIdx > 0 ? raw.substring(1, starIdx) : raw.substring(1).trim();
            String[] parts = body.split(",", -1);
            if (parts.length < 2) return;

            String header = parts[0];
            if (header.length() < 5) return;
            String talker = header.substring(0, 2);
            String sentence = header.substring(2);

            if ("GSA".equals(sentence) && parts.length >= 18) {
                // $--GSA,mode,fix,sv1..sv12,pdop,hdop,vdop
                double pdop = parseDoubleSafe(parts[15]);
                double hdop = parseDoubleSafe(parts[16]);
                double vdop = parseDoubleSafe(parts[17]);
                synchronized (lock) {
                    if (!Double.isNaN(pdop)) lastPdop = pdop;
                    if (!Double.isNaN(hdop)) lastHdop = hdop;
                    if (!Double.isNaN(vdop)) lastVdop = vdop;
                }
            } else if ("GGA".equals(sentence) && parts.length >= 12) {
                double altMsl = parseDoubleSafe(parts[9]);
                double lat = parseNmeaCoord(parts[2], parts[3]);
                double lon = parseNmeaCoord(parts[4], parts[5]);
                int fixQ = (int) parseDoubleSafe(parts[6]);
                double hdop = parseDoubleSafe(parts[8]);
                synchronized (lock) {
                    if (!Double.isNaN(altMsl)) lastAltMsl = altMsl;
                    if (!Double.isNaN(lat) && !Double.isNaN(lon) && fixQ > 0) {
                        String cKey = talkerToConstellation(talker);
                        if (cKey != null) {
                            observedConstellations.add(cKey);
                            JSONObject cFix = new JSONObject();
                            cFix.put("lat", lat);
                            cFix.put("lon", lon);
                            cFix.put("altMsl", Double.isNaN(altMsl) ? JSONObject.NULL : altMsl);
                            cFix.put("hdop", Double.isNaN(hdop) ? JSONObject.NULL : hdop);
                            cFix.put("timestamp", timestamp > 0 ? timestamp : System.currentTimeMillis());
                            constellationFixes.put(cKey, cFix);
                        }
                    } else {
                        String cKey = talkerToConstellation(talker);
                        if (cKey != null) {
                            observedConstellations.add(cKey);
                        }
                    }
                }
            }
        } catch (Exception ignored) {}
    }

    private String talkerToConstellation(String talker) {
        if ("GP".equals(talker)) return "GPS";
        if ("GA".equals(talker)) return "GAL";
        if ("GB".equals(talker) || "BD".equals(talker)) return "BEIDOU";
        if ("GL".equals(talker)) return "GLONASS";
        return null;
    }

    private double parseNmeaCoord(String val, String hemi) {
        if (val == null || val.isEmpty() || hemi == null || hemi.isEmpty()) return Double.NaN;
        try {
            double raw = Double.parseDouble(val);
            int degDigits = ("E".equals(hemi) || "W".equals(hemi)) ? 3 : 2;
            if (val.indexOf('.') < degDigits + 2) return Double.NaN;
            double deg = Math.floor(raw / 100.0);
            double min = raw - (deg * 100.0);
            double dec = deg + (min / 60.0);
            if ("S".equals(hemi) || "W".equals(hemi)) dec = -dec;
            return dec;
        } catch (Exception e) {
            return Double.NaN;
        }
    }

    private double parseDoubleSafe(String s) {
        if (s == null || s.trim().isEmpty()) return Double.NaN;
        try {
            return Double.parseDouble(s.trim());
        } catch (Exception e) {
            return Double.NaN;
        }
    }

    @JavascriptInterface
    public String getGnssSnapshotJson() {
        try {
            JSONObject root = new JSONObject();
            synchronized (lock) {
                root.put("satellites", latestSatellites);

                JSONObject loc = new JSONObject();
                if (!Double.isNaN(lastLat)) loc.put("latitude", lastLat);
                if (!Double.isNaN(lastLon)) loc.put("longitude", lastLon);
                if (!Double.isNaN(lastAltMsl)) loc.put("altitudeMsl", lastAltMsl);
                else if (!Double.isNaN(lastAltEllipsoid)) loc.put("altitudeMsl", lastAltEllipsoid);
                loc.put("speedMs", lastSpeedMs);
                if (!Float.isNaN(lastBearing)) loc.put("bearing", lastBearing);
                if (!Float.isNaN(lastAccuracyM)) loc.put("accuracy", lastAccuracyM);
                loc.put("fixTimeMs", lastFixTimeMs);
                root.put("location", loc);

                JSONObject dop = new JSONObject();
                if (!Double.isNaN(lastPdop)) dop.put("pdop", lastPdop);
                if (!Double.isNaN(lastHdop)) dop.put("hdop", lastHdop);
                if (!Double.isNaN(lastVdop)) dop.put("vdop", lastVdop);
                root.put("dop", dop);

                JSONObject cFixes = new JSONObject();
                for (Map.Entry<String, JSONObject> entry : constellationFixes.entrySet()) {
                    cFixes.put(entry.getKey(), entry.getValue());
                }
                root.put("constellationFixes", cFixes);

                JSONArray obsArr = new JSONArray();
                for (String c : observedConstellations) {
                    obsArr.put(c);
                }
                root.put("observedConstellations", obsArr);

                JSONObject sensors = new JSONObject();
                sensors.put("hasMagSensor", hasMagSensor);
                sensors.put("magTotalUt", Math.round(magTotalUt));
                sensors.put("magHorizUt", Math.round(magHorizUt));
                sensors.put("accelG", Math.round(accelNetG * 100.0) / 100.0);
                sensors.put("hasLightSensor", hasLightSensor);
                sensors.put("lux", Math.round(lightLux * 10.0) / 10.0);
                root.put("sensors", sensors);
            }

            // Battery info
            JSONObject battery = new JSONObject();
            try {
                Intent batteryStatus = context.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
                if (batteryStatus != null) {
                    int level = batteryStatus.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                    int scale = batteryStatus.getIntExtra(BatteryManager.EXTRA_SCALE, -1);
                    int voltageMv = batteryStatus.getIntExtra(BatteryManager.EXTRA_VOLTAGE, -1);
                    int tempTenthC = batteryStatus.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, -1);
                    if (level >= 0 && scale > 0) {
                        battery.put("level", Math.round((level * 100f) / scale));
                    }
                    if (voltageMv > 0) {
                        battery.put("voltageV", Math.round((voltageMv / 1000.0) * 100.0) / 100.0);
                    }
                    if (tempTenthC > 0) {
                        battery.put("tempC", Math.round(tempTenthC / 10.0));
                    }
                }
            } catch (Exception ignored) {}
            root.put("battery", battery);
            root.put("timestamp", System.currentTimeMillis());

            return root.toString();
        } catch (Exception e) {
            return "{}";
        }
    }
}
