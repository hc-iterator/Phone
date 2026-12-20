package com.claws.term;

import android.app.Activity;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;

import org.mozilla.geckoview.GeckoResult;
import org.mozilla.geckoview.GeckoRuntime;
import org.mozilla.geckoview.GeckoSession;
import org.mozilla.geckoview.GeckoView;
import org.mozilla.geckoview.WebExtension;

/**
 * v0.90：最新 GeckoView（162）最小内嵌页。
 * intent.getExtra("url") 指定要加载的页面；没有就给 ClawsGO 登录页。
 */
public class GeckoActivity extends Activity {
    private static final String TAG = "ClawsTerm";
    private GeckoRuntime runtime;
    private GeckoSession session;
    private GeckoView view;
    private volatile boolean tokenDelivered = false;

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        String url = getIntent() != null ? getIntent().getStringExtra("url") : null;
        if (url == null || url.isEmpty()) url = "https://app.clawsgo.cn/login";
        Log.i(TAG, "[gecko] GeckoActivity onCreate url=" + url + " sdk=" + Build.VERSION.SDK_INT);
        try {
            runtime = GeckoRuntime.getDefault(this);
            Log.i(TAG, "[gecko] GeckoRuntime.getDefault ok");
            installTokenExtension(runtime);
            session = new GeckoSession();
            session.setProgressDelegate(new GeckoSession.ProgressDelegate() {
                @Override public void onPageStart(GeckoSession s, String u) {
                    Log.i(TAG, "[gecko] pageStart " + u);
                }
                @Override public void onPageStop(GeckoSession s, boolean success) {
                    Log.i(TAG, "[gecko] pageStop success=" + success);
                }
            });
            session.setContentDelegate(new GeckoSession.ContentDelegate() {
                @Override public void onTitleChange(GeckoSession s, String title) {
                    Log.i(TAG, "[gecko] title=" + title);
                }
                @Override public void onCrash(GeckoSession s) {
                    Log.e(TAG, "[gecko] ContentDelegate.onCrash");
                }
            });
            session.setNavigationDelegate(new GeckoSession.NavigationDelegate() {
                @Override public void onLocationChange(GeckoSession s, String url,
                        java.util.List<GeckoSession.PermissionDelegate.ContentPermission> perms,
                        Boolean hasUserGesture) {
                    Log.i(TAG, "[gecko] location=" + url);
                }
            });
            session.open(runtime);
            Log.i(TAG, "[gecko] session.open ok");
            view = new GeckoView(this);
            view.setSession(session);
            setContentView(view);
            Log.i(TAG, "[gecko] setContentView(GeckoView) ok");
            session.loadUri(url);
            Log.i(TAG, "[gecko] loadUri called");
        } catch (Throwable t) {
            Log.e(TAG, "[gecko] exception: " + Log.getStackTraceString(t));
            finish();
        }
    }

    @Override protected void onDestroy() {
        try { if (session != null) session.close(); } catch (Throwable ignored) {}
        super.onDestroy();
    }

    /** v0.90：GeckoView 没有 evaluateJS；用内置 WebExtension content script 读 localStorage.clawsgo_token 并回传。 */
    private void installTokenExtension(GeckoRuntime rt) {
        try {
            rt.getWebExtensionController()
                    .ensureBuiltIn("resource://android/assets/extensions/claws_token/", "claws-token@clouddsh.local")
                    .accept(ext -> {
                        Log.i(TAG, "[gecko] webext installed id=" + ext.id);
                        WebExtension.MessageDelegate md = new WebExtension.MessageDelegate() {
                            @Override public GeckoResult<Object> onMessage(String nativeApp, Object message, WebExtension.MessageSender sender) {
                                Log.i(TAG, "[gecko] ext message nativeApp=" + nativeApp + " msgLen=" + String.valueOf(message).length());
                                try {
                                    String tv = "";
                                    String href = "";
                                    String type = "";
                                    Log.i(TAG, "[gecko] ext msg class=" + (message == null ? "null" : message.getClass().getName()));
                                    if (message instanceof org.json.JSONObject) {
                                        org.json.JSONObject jo = (org.json.JSONObject) message;
                                        tv = jo.optString("token", "");
                                        href = jo.optString("href", "");
                                        type = jo.optString("type", "");
                                    } else if (message instanceof java.util.Map) {
                                        java.util.Map<?, ?> mm = (java.util.Map<?, ?>) message;
                                        Object v = mm.get("token");
                                        tv = v instanceof String ? (String) v : "";
                                        href = String.valueOf(mm.get("href"));
                                        type = String.valueOf(mm.get("type"));
                                    }
                                    Log.i(TAG, "[gecko] ext diag type=" + type + " tokenLen=" + tv.length() + " href=" + href);
                                    if (!tv.isEmpty() && !tokenDelivered) {
                                        final String token = tv;
                                        tokenDelivered = true;
                                        if ("platform_token".equals(type)) {
                                            Log.i(TAG, "[gecko] got platform userToken len=" + token.length() + " → prefs platform_token + sink");
                                            getSharedPreferences("clawsgo", MODE_PRIVATE).edit().putString("platform_token", token).apply();
                                            runOnUiThread(() -> {
                                                if (MainActivity.geckoPlatformTokenSink != null) MainActivity.geckoPlatformTokenSink.accept(token);
                                                finish();
                                            });
                                        } else {
                                            Log.i(TAG, "[gecko] got clawsgo_token len=" + token.length() + " → prefs + sink");
                                            getSharedPreferences("clawsgo", MODE_PRIVATE).edit().putString("clawsgo_token", token).apply();
                                            runOnUiThread(() -> {
                                                if (MainActivity.geckoTokenSink != null) MainActivity.geckoTokenSink.accept(token);
                                                finish();
                                            });
                                        }
                                    }
                                } catch (Throwable t) {
                                    Log.e(TAG, "[gecko] ext msg error: " + t);
                                }
                                return GeckoResult.fromValue(null);
                            }
                        };
                        // content script 的消息要用 SessionController.setMessageDelegate（不是 extension.setMessageDelegate）。
                        session.getWebExtensionController().setMessageDelegate(ext, md, "browser");
                        try { if (session != null) session.reload(); } catch (Throwable ignored) {}
                    }, err -> {
                        Log.e(TAG, "[gecko] webext ensureBuiltIn error: " + err);
                    });
        } catch (Throwable t) {
            Log.e(TAG, "[gecko] webext install exception " + Log.getStackTraceString(t));
        }
    }
}
