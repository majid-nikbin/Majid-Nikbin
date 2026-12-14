package com.mariner.pro;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkInfo;
import android.os.Build;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONObject;

/**
 * Lightweight, zero-retry background version checker against Myket storefront.
 * Checks OS connectivity first so offline launches never hang or loop.
 */
public class MarinerMyketUpdater {
    private final Context context;
    private final WebView webView;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean inFlight = new AtomicBoolean(false);

    private static final Pattern SOFTWARE_VERSION_PATTERN =
        Pattern.compile("\"softwareVersion\"\\s*:\\s*\"([0-9]+(?:\\.[0-9]+)+)\"", Pattern.CASE_INSENSITIVE);
    private static final Pattern VERSION_NAME_PATTERN =
        Pattern.compile("\"versionName\"\\s*:\\s*\"([0-9]+(?:\\.[0-9]+)+)\"", Pattern.CASE_INSENSITIVE);
    private static final Pattern PERSIAN_VERSION_PATTERN =
        Pattern.compile("نسخه\\s*[:：]?\\s*([0-9]+(?:\\.[0-9]+)+)");

    public MarinerMyketUpdater(Context context, WebView webView) {
        this.context = context.getApplicationContext();
        this.webView = webView;
    }

    @JavascriptInterface
    public boolean isNetworkAvailable() {
        try {
            ConnectivityManager cm = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Network network = cm.getActiveNetwork();
                if (network == null) return false;
                NetworkCapabilities caps = cm.getNetworkCapabilities(network);
                if (caps == null) return false;
                boolean hasInternet = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
                boolean hasTransport =
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ||
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) ||
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN);
                return hasInternet && hasTransport;
            } else {
                @SuppressWarnings("deprecation")
                NetworkInfo info = cm.getActiveNetworkInfo();
                return info != null && info.isConnected();
            }
        } catch (Exception ignored) {
            return false;
        }
    }

    @JavascriptInterface
    public void checkMyketVersionAsync(final String packageId, final String callbackName) {
        if (callbackName == null || !callbackName.matches("^[a-zA-Z0-9_]+$")) {
            return;
        }
        if (packageId == null || !packageId.matches("^[a-zA-Z0-9._]+$")) {
            dispatchResult(callbackName, false, null, "invalid_package");
            return;
        }
        if (!isNetworkAvailable()) {
            dispatchResult(callbackName, false, null, "offline");
            return;
        }
        if (!inFlight.compareAndSet(false, true)) {
            return;
        }

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL("https://myket.ir/app/" + packageId);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(5000);
                conn.setInstanceFollowRedirects(true);
                conn.setUseCaches(false);
                conn.setRequestProperty(
                    "User-Agent",
                    "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36"
                );
                conn.setRequestProperty("Accept-Language", "fa-IR,fa;q=0.9,en;q=0.8");

                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    dispatchResult(callbackName, false, null, "http_" + status);
                    return;
                }

                StringBuilder html = new StringBuilder(32768);
                try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8)
                )) {
                    char[] buf = new char[4096];
                    int read;
                    int total = 0;
                    final int maxChars = 512 * 1024;
                    while ((read = reader.read(buf)) != -1 && total < maxChars) {
                        html.append(buf, 0, read);
                        total += read;
                    }
                }

                String latestVersion = extractVersion(html.toString());
                if (latestVersion != null && !latestVersion.isEmpty()) {
                    dispatchResult(callbackName, true, latestVersion, null);
                } else {
                    dispatchResult(callbackName, false, null, "version_not_found");
                }
            } catch (Exception e) {
                dispatchResult(callbackName, false, null, "network_error");
            } finally {
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {}
                }
                inFlight.set(false);
            }
        });
    }

    private String extractVersion(String html) {
        if (html == null || html.isEmpty()) return null;
        Matcher m1 = SOFTWARE_VERSION_PATTERN.matcher(html);
        if (m1.find()) return m1.group(1).trim();

        Matcher m2 = VERSION_NAME_PATTERN.matcher(html);
        if (m2.find()) return m2.group(1).trim();

        Matcher m3 = PERSIAN_VERSION_PATTERN.matcher(html);
        if (m3.find()) return m3.group(1).trim();

        return null;
    }

    private void dispatchResult(final String callbackName, boolean ok, String latestVersion, String reason) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("ok", ok);
            if (latestVersion != null) {
                payload.put("latestVersion", latestVersion);
            }
            if (reason != null) {
                payload.put("reason", reason);
            }
            final String json = payload.toString();
            if (webView != null) {
                webView.post(() -> {
                    try {
                        webView.evaluateJavascript(
                            "if(typeof window['" + callbackName + "']==='function'){window['" + callbackName + "'](" + json + ");}",
                            null
                        );
                    } catch (Exception ignored) {}
                });
            }
        } catch (Exception ignored) {}
    }
}
