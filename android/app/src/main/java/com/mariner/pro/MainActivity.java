package com.mariner.pro;

import android.os.Bundle;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private LocalAssetServer localServer;
    private MarinerNativeStorage nativeStorage;
    private MarinerGnssBridge gnssBridge;
    private MarinerMyketUpdater myketUpdater;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            localServer = new LocalAssetServer(getAssets());
            localServer.start();
        } catch (Exception ignored) {}

        try {
            nativeStorage = new MarinerNativeStorage(this);
            gnssBridge = new MarinerGnssBridge(this);
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                myketUpdater = new MarinerMyketUpdater(this, webView);
                webView.addJavascriptInterface(nativeStorage, "MarinerNativeStorage");
                webView.addJavascriptInterface(gnssBridge, "MarinerGnssBridge");
                webView.addJavascriptInterface(myketUpdater, "MarinerMyketUpdater");
            }
        } catch (Exception ignored) {}
    }

    @Override
    public void onDestroy() {
        if (gnssBridge != null) {
            gnssBridge.stopGnssTracking();
        }
        if (localServer != null) {
            localServer.stop();
        }
        super.onDestroy();
    }
}
