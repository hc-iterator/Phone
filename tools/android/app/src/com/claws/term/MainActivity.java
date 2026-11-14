package com.claws.term;

import android.app.Activity;
import android.os.Bundle;
import android.util.Log;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * CludeDSH —— 在手机上打开云端 DSH 界面。
 *
 * 结构：
 *   WebView → http://127.0.0.1:8099（LocalProxy）→ 云端 dsh web
 *
 * 为什么不直接在 WebView 里拦截：shouldInterceptRequest 会缓冲流式响应，SSE 收不到增量，
 * 前端一直报 connection lost。改由本地代理做真正的流式透传。
 *
 * 本地代理负责把三样东西换成本地降级版（老 WebView 的 Chrome 80 跑不了现代语法）：
 *   /assets/*.js  —— 构建时用 esbuild 降级过
 *   /plugins/??…  —— 云端下发的 10 MB 插件包，同样降级过
 *   首页 HTML     —— 注入 polyfill，并改写 boot 脚本里的 ??= 语法
 */
public class MainActivity extends Activity implements LocalProxy.AssetSource {

    private static final String TAG = "CludeDSH";
    private static final int PROXY_PORT = 8099;

    /**
     * 固定入口（gate）：容器里的 dsh_gate.py 监听 3400，自己去读 /tmp/dsh_token.txt
     * 并注入 token，所以 dsh web 重启换 token 后这里不用跟着改。
     */
    private static final String DSH_TOKEN_URL =
            "https://3400-0fac9b35-57fc-4db6-85af-402bb29bb491.sandbox.dormice.clawsgo.cn/";

    private static final String UPSTREAM =
            "https://3400-0fac9b35-57fc-4db6-85af-402bb29bb491.sandbox.dormice.clawsgo.cn";

    private LocalProxy proxy;
    private WebView web;
    /** 是否已经从 WebView 拿到 cookie 并切到本地代理。 */
    private boolean switched = false;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        try {
            web = new WebView(this);
            setContentView(web);
            web.getSettings().setJavaScriptEnabled(true);
            web.getSettings().setDomStorageEnabled(true);
            web.getSettings().setDatabaseEnabled(true);
            WebView.setWebContentsDebuggingEnabled(true);

            // gate 现在自己持有 cookie（ClawsGO 会把 Cookie/Set-Cookie 都剥掉，客户端拿不到），
            // 所以不需要 WebView 先登录，直接连本地代理即可。
            web.setWebViewClient(new WebViewClient());

            // 清掉 WebView 里可能残留的旧会话 cookie —— 用旧 cookie 请求会被 DSH 401，
            // 而 onPageFinished 又会把这份旧 cookie 当成"登录成功"，导致一直卡在 401。
            CookieManager.getInstance().setAcceptCookie(true);
            CookieManager.getInstance().removeAllCookies(null);
            CookieManager.getInstance().flush();
            web.clearCache(true);
            web.clearHistory();
            web.clearFormData();
            // 清掉 WebView 的站点数据（cookie 之外的 localStorage/IndexedDB 也会缓存登录态）
            android.webkit.WebStorage.getInstance().deleteAllData();

            proxy = new LocalProxy(UPSTREAM, this, PROXY_PORT);
            proxy.start();

            // 直接进本地代理；它转发到 gate，由 gate 注入 cookie
            web.loadUrl("http://127.0.0.1:" + PROXY_PORT + "/");
        } catch (Throwable t) {
            Log.e(TAG, "启动失败", t);
            showError(t);
        }
    }

    private static String token() {
        int i = DSH_TOKEN_URL.indexOf("?token=");
        return i < 0 ? "" : DSH_TOKEN_URL.substring(i + 7);
    }

    // ------------------------------------------------------------ AssetSource

    @Override
    public byte[] read(String name) {
        try {
            InputStream in = getAssets().open(name);
            byte[] data = readAll(in);
            in.close();
            return data;
        } catch (Exception e) {
            Log.e(TAG, "asset missing: " + name);
            return null;
        }
    }

    @Override
    public String fetchHome(String url) {
        try {
            // 取首页也走 LocalProxy 的 SSLSocket —— HttpURLConnection 传不了 cookie
            String html = proxy == null ? null : proxy.fetchHome(url);
            if (html == null) return null;

            // 服务端 boot 脚本里的 ??= 是 Chrome 85+ 语法，老 WebView 会语法报错，改写成等价老写法
            html = html.replace(
                    "(globalThis.__DSH_BOOT_READY__ ??= Promise.withResolvers())",
                    "(globalThis.__DSH_BOOT_READY__ || (globalThis.__DSH_BOOT_READY__ = Promise.withResolvers()))");

            // 在第一个 script 之前注入 polyfill
            String polyfill = new String(read("dsh/pre-polyfill.js"), "UTF-8");
            int at = html.indexOf("<script");
            if (at < 0) at = html.indexOf("</head>");
            if (at >= 0) {
                html = html.substring(0, at) + "<script>" + polyfill + "</script>" + html.substring(at);
            }
            return html;
        } catch (Exception e) {
            Log.e(TAG, "fetchHome failed: " + e);
            return null;
        }
    }

    // ------------------------------------------------------------ 工具

    private static byte[] readAll(InputStream in) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        return out.toByteArray();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (proxy != null) proxy.stop();
    }

    private void showError(Throwable t) {
        android.widget.ScrollView scroll = new android.widget.ScrollView(this);
        android.widget.TextView tv = new android.widget.TextView(this);
        tv.setTextSize(12);
        tv.setPadding(24, 60, 24, 24);
        tv.setText("启动失败\n\n" + Log.getStackTraceString(t));
        scroll.addView(tv);
        setContentView(scroll);
    }
}









