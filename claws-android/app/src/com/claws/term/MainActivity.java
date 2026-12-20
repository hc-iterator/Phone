package com.claws.term;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.ResolveInfo;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/**
 * CloudDSH 新版界面（连接逻辑沿用旧版）：
 *   主界面：顶部虚拟机 Token 输入框 → 中间三步进度（拉起云主机 / 拉起 DSH / 打开 DSH 连接）→ 底部按钮。
 *   第三步就绪后按钮文字变「打开Chrome浏览器」，点击切到「Token 分配显示界面」；
 *   Token 分配界面：上面已分配 Token 列表（掩码 / 删除原因），底部同一个按钮「打开网页端」。
 *   旧逻辑保留：token → getTeams → getHosts → openHostView → createTerminalTicket
 *   → okhttp WebSocket /terminal/ws → 发 bash ~/up.sh → 轮询 /tmp/dsh_token.txt → 解析 URL
 *   → 选择打开方式（选浏览器并记住 browser_pkg / 复制链接 / 内置 LocalProxy）与 WebView 登录取 clawsgo_token。
 */
public class MainActivity extends Activity implements LocalProxy.AssetSource {
    private static final String API = "https://api.clawsgo.cn";
    private static final String TAG = "ClawsTerm";
    /** v0.90：GeckoView 内置 WebExtension 回传 clawsgo_token 的桥。 */
    public static volatile java.util.function.Consumer<String> geckoTokenSink;
    /** v0.93：GeckoView 内置 WebExtension 回传 platform userToken 的桥。 */
    public static volatile java.util.function.Consumer<String> geckoPlatformTokenSink;
    /** 直开那条路保留给新版 WebView 手机（如红米K20）：改 true 即走 ACTION_VIEW；默认 false 走 LocalProxy 降级。 */
    private static final boolean USE_DIRECT = false;

    private static final String PREFS = "clawsgo";
    private static final String KEY_TOKEN = "clawsgo_token";
    private static final String KEY_BROWSER = "browser_pkg";
    /** 日志上报小站：POST 纯文本 → 追加到 phone-logs.txt；可改，留空回落这里。 */
    private static final String KEY_LOG_URL = "log_url";
    private static final String DEFAULT_LOG_URL = "http://192.168.8.67:8123/log";
    private static final String KEY_PLATFORM_TOKEN = "platform_token";
    private static final String KEY_LOGIN_PHONE = "login_phone";
    private static final String CHROME_PKG = "org.chromium.chrome";

    // ── 配色 ──
    private static final int C_BG = 0xFFF5F7FB;
    private static final int C_CARD = 0xFFFFFFFF;
    private static final int C_CARD_STROKE = 0xFFE2E8F0;
    private static final int C_FIELD = 0xFFF1F5F9;
    private static final int C_TEXT = 0xFF111827;
    private static final int C_MUTED = 0xFF6B7280;
    private static final int C_DIM = 0xFF9CA3AF;
    private static final int C_ACCENT = 0xFF0284C7;
    private static final int C_PRIMARY = 0xFF2563EB;
    private static final int C_GREEN = 0xFF16A34A;
    private static final int C_RED = 0xFFDC2626;

    // ── 三步 ──
    private static final int ST_COUNT = 3;
    private static final int ST_PENDING = 0, ST_RUNNING = 1, ST_DONE = 2, ST_FAILED = 3;
    private static final String[] STEP_TITLES = {"拉起云主机", "拉起 DSH", "打开 DSH 连接"};
    private static final String[] ST_TEXT = {"未开始", "进行中", "完成", "失败"};
    private final int[] stepState = {ST_PENDING, ST_PENDING, ST_PENDING};
    private final TextView[] stepBadge = new TextView[ST_COUNT];
    private final TextView[] stepTitle = new TextView[ST_COUNT];
    private final TextView[] stepDetail = new TextView[ST_COUNT];
    private final TextView[] stepStatus = new TextView[ST_COUNT];

    // ── 视图 ──
    private FrameLayout appRoot;
    private View mainRoot;
    private LinearLayout tokenRoot, tokenList;
    private TextView go, tokenCount;
    private ScrollView logScroll;
    private TextView logToggle;
    private boolean logExpanded = false;
    private boolean onTokenScreen = false;
    private static final class TokenRowView { String id; long issuedAt; double spentCny; TextView countdown; }
    private final List<TokenRowView> tokenRows = new ArrayList<>();
    private boolean receiverOn = false;

    // v0.93 四级导航：主页面 → ① ClawsGO 登录 ② DeepSeek 登录 ③ 云主机连接 ④ key 分配
    private static final int SCR_HOME = 0, SCR_CONNECT = 1, SCR_CLAWSGO = 2, SCR_DEEPSEEK = 3, SCR_KEYS = 4;
    private int currentScreen = SCR_HOME;
    private View homeRoot, clawsgoRoot, deepseekRoot;
    private TextView clawsgoStateText, deepseekStateText;

    private EditText tokenBox;
    private EditText logBox;
    /** v0.89：platform.deepseek.com 的 localStorage.userToken 值（只存 prefs、不打印）。 */
    private EditText platformTokenBox;
    /** v0.89：ClawsGO 用户名（手机号）/密码登录，换新的 clawsgo_token。 */
    private EditText loginPhoneBox;
    private EditText loginPasswordBox;
    /** v0.89：token-agent 控制面状态（secret 只在内存，不打印不落盘）。 */
    private volatile String tokenAgentSecret = "";
    private volatile String tokenAgentBase = "";
    private volatile boolean awaitingAgentSecret = false;
    private volatile int tokenAgentGen = 0;
    private volatile String lastAgentState = "";
    private volatile long lastAgentEpoch = -1;
    private volatile int agentStatusFails = 0;
    private volatile boolean platformBusy = false;
    private volatile long lastUsageAuditMs = 0;
    private volatile String lastPlatformErr = "";
    private TextView out;
    /** 主界面「将要打开的 URL」展示与复制按钮（随解析/刷新更新；只显示实际会交给 ACTION_VIEW 的 target）。 */
    private TextView urlView;
    private volatile String displayedUrl = "";
    /** 日志上报：后台线程队列 + 当前流程转录（自动打开后整份快照再 POST 一次）。 */
    private final Object uploadLock = new Object();
    private final StringBuilder uploadQueue = new StringBuilder();
    private boolean uploadWorkerOn = false;
    private final Object flowLock = new Object();
    private final StringBuilder flowTranscript = new StringBuilder();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final OkHttpClient http = new OkHttpClient();
    private volatile WebSocket ws;
    /** ws 是否仍处于打开状态：刷新最新 token URL 必须走还开着的终端。 */
    private volatile boolean wsConnected = false;
    private final StringBuilder outBuf = new StringBuilder();
    private volatile boolean opened = false;
    private volatile boolean upSent = false;
    private boolean upRetried = false;
    private volatile boolean polling = false;
    private int pollCount = 0;

    /** 点「打开网页端」→ 先重读 /tmp/dsh_token.txt 拿当前最新 URL 再打开。 */
    private volatile boolean refreshing = false;
    private static final int REFRESH_MAX_POLLS = 10; // 约 5s + 9×2s ≈ 23s 超时
    /** 最近一次「②复制链接」写进剪贴板的字符串（用于和 ACTION_VIEW 的 data 逐字节对比）。 */
    private volatile String lastCopiedUrl = null;

    private volatile String activeToken = "";
    private volatile boolean connecting = false;
    private volatile boolean urlReady = false;
    /** 每次点「连接」自增，旧连接的 OkHttp 回调/延时任务一律忽略。 */
    private int connSeq = 0;
    /** 每次点「连接」自增，旧的轮询 Runnable 到期后直接作废。 */
    private int pollGen = 0;

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    // ══════════════════════════════════════════════════════════════════
    // 一、界面搭建
    // ══════════════════════════════════════════════════════════════════

    private int dp(float v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private TextView text(String s, float sp, int color, int style) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        t.setTypeface(Typeface.DEFAULT, style);
        return t;
    }

    private LinearLayout.LayoutParams lp(int w, int h, float weight) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(w, h);
        p.weight = weight;
        return p;
    }

    private GradientDrawable round(int fill, int stroke, float radiusDp) {
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.RECTANGLE);
        g.setColor(fill);
        g.setCornerRadius(dp(radiusDp));
        if (stroke != Color.TRANSPARENT) g.setStroke(dp(1), stroke);
        return g;
    }

    private GradientDrawable circle(int fill, int stroke) {
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.OVAL);
        g.setColor(fill);
        if (stroke != Color.TRANSPARENT) g.setStroke(dp(1), stroke);
        return g;
    }

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        try {
            getWindow().setStatusBarColor(C_BG);
            getWindow().setNavigationBarColor(C_BG);
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
            getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        } catch (Throwable ignored) {}

        mainRoot = buildMainScreen();
        tokenRoot = buildTokenScreen();
        homeRoot = buildHomeScreen();
        clawsgoRoot = buildClawsgoScreen();
        deepseekRoot = buildDeepseekScreen();
        tokenRoot.setVisibility(View.GONE);
        mainRoot.setVisibility(View.GONE);
        clawsgoRoot.setVisibility(View.GONE);
        deepseekRoot.setVisibility(View.GONE);

        appRoot = new FrameLayout(this);
        appRoot.setBackgroundColor(C_BG);
        appRoot.addView(homeRoot, new FrameLayout.LayoutParams(MATCH, MATCH));
        appRoot.addView(mainRoot, new FrameLayout.LayoutParams(MATCH, MATCH));
        appRoot.addView(tokenRoot, new FrameLayout.LayoutParams(MATCH, MATCH));
        appRoot.addView(clawsgoRoot, new FrameLayout.LayoutParams(MATCH, MATCH));
        appRoot.addView(deepseekRoot, new FrameLayout.LayoutParams(MATCH, MATCH));

        // 「同一个按钮」：两个界面共用底部这一颗，文字随界面切换。
        go = new TextView(this);
        go.setText("连接");
        go.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        go.setTypeface(Typeface.DEFAULT_BOLD);
        go.setTextColor(Color.WHITE);
        go.setGravity(Gravity.CENTER);
        go.setBackground(round(C_PRIMARY, Color.TRANSPARENT, 16f));
        go.setClickable(true);
        go.setFocusable(true);
        try { go.setElevation(dp(6)); } catch (Throwable ignored) {}
        go.setOnClickListener(v -> onPrimaryClicked());
        FrameLayout.LayoutParams glp = new FrameLayout.LayoutParams(MATCH, dp(54));
        glp.gravity = Gravity.BOTTOM;
        glp.leftMargin = dp(20);
        glp.rightMargin = dp(20);
        glp.bottomMargin = dp(20);
        appRoot.addView(go, glp);

        setContentView(appRoot);
        for (int i = 0; i < ST_COUNT; i++) refreshStepStyle(i);
        updateGoButton();
        applyLogVisibility();
        showScreen(SCR_HOME);
    }

    private static final int MATCH = ViewGroup.LayoutParams.MATCH_PARENT;
    private static final int WRAP = ViewGroup.LayoutParams.WRAP_CONTENT;

    /** 主界面：顶部 Token 输入框 + 中间三步卡片 + 运行日志（可折叠）+ 底部共用按钮（悬浮在 appRoot）。 */
    private View buildMainScreen() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(C_BG);
        int padH = dp(20);
        root.setPadding(padH, dp(16), padH, dp(100));

        TextView brand = text("CloudDSH", 28, C_TEXT, Typeface.BOLD);
        brand.setLetterSpacing(0.01f);
        root.addView(brand);
        TextView sub = text("云端 DSH · 三步连接", 13, C_MUTED, Typeface.NORMAL);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(MATCH, WRAP);
        slp.topMargin = dp(2);
        root.addView(sub, slp);
        LinearLayout.LayoutParams mblp = new LinearLayout.LayoutParams(WRAP, WRAP);
        mblp.topMargin = dp(8);
        root.addView(backLink(), mblp);

        // ── 顶部：虚拟机 Token（就是原来的 clawsgo_token）──
        LinearLayout tokenCard = new LinearLayout(this);
        tokenCard.setOrientation(LinearLayout.VERTICAL);
        tokenCard.setBackground(round(C_CARD, C_CARD_STROKE, 18f));
        tokenCard.setPadding(dp(16), dp(14), dp(16), dp(14));
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(MATCH, WRAP);
        clp.topMargin = dp(20);
        root.addView(tokenCard, clp);

        TextView label = text("虚拟机 Token", 12, C_MUTED, Typeface.BOLD);
        label.setLetterSpacing(0.08f);
        tokenCard.addView(label);

        LinearLayout field = new LinearLayout(this);
        field.setOrientation(LinearLayout.VERTICAL);
        field.setBackground(round(C_FIELD, 0xFFE2E8F0, 12f));
        field.setPadding(dp(12), 0, dp(12), 0);
        LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(MATCH, WRAP);
        flp.topMargin = dp(8);
        tokenCard.addView(field, flp);

        tokenBox = new EditText(this);
        tokenBox.setHint("输入 clawsgo_token（留空可网页登录）");
        tokenBox.setHintTextColor(C_DIM);
        tokenBox.setTextColor(C_TEXT);
        tokenBox.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        tokenBox.setSingleLine(true);
        tokenBox.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        tokenBox.setImeOptions(EditorInfo.IME_ACTION_DONE);
        tokenBox.setBackgroundColor(Color.TRANSPARENT);
        tokenBox.setPadding(0, dp(10), 0, dp(10));
        try { tokenBox.setText(prefs().getString(KEY_TOKEN, "")); } catch (Throwable ignored) {}
        field.addView(tokenBox, new LinearLayout.LayoutParams(MATCH, WRAP));

        // ── 日志上报地址（POST 纯文本到局域网小站；可改，留空回落内置默认）──
        LinearLayout upCard = new LinearLayout(this);
        upCard.setOrientation(LinearLayout.VERTICAL);
        upCard.setBackground(round(C_CARD, C_CARD_STROKE, 18f));
        upCard.setPadding(dp(16), dp(12), dp(16), dp(12));
        LinearLayout.LayoutParams ulp = new LinearLayout.LayoutParams(MATCH, WRAP);
        ulp.topMargin = dp(12);
        root.addView(upCard, ulp);
        TextView upLabel = text("日志上报地址（POST 纯文本，可改）", 12, C_MUTED, Typeface.BOLD);
        upCard.addView(upLabel);
        logBox = new EditText(this);
        logBox.setHint(DEFAULT_LOG_URL);
        logBox.setHintTextColor(C_DIM);
        logBox.setTextColor(C_TEXT);
        logBox.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        logBox.setSingleLine(true);
        logBox.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        logBox.setImeOptions(EditorInfo.IME_ACTION_DONE);
        logBox.setBackgroundColor(Color.TRANSPARENT);
        logBox.setPadding(0, dp(6), 0, dp(6));
        try { logBox.setText(prefs().getString(KEY_LOG_URL, DEFAULT_LOG_URL)); } catch (Throwable ignored) {}
        upCard.addView(logBox, new LinearLayout.LayoutParams(MATCH, WRAP));

        // ── 中间：三步状态 ──
        LinearLayout prog = new LinearLayout(this);
        prog.setOrientation(LinearLayout.VERTICAL);
        prog.setBackground(round(C_CARD, C_CARD_STROKE, 20f));
        prog.setPadding(dp(18), dp(16), dp(18), dp(16));
        LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(MATCH, WRAP);
        plp.topMargin = dp(18);
        root.addView(prog, plp);

        TextView sec = text("连接进度", 12, C_MUTED, Typeface.BOLD);
        sec.setLetterSpacing(0.1f);
        prog.addView(sec);

        for (int i = 0; i < ST_COUNT; i++) {
            if (i > 0) {
                View div = new View(this);
                div.setBackgroundColor(C_CARD_STROKE);
                LinearLayout.LayoutParams dl = new LinearLayout.LayoutParams(MATCH, dp(1));
                dl.leftMargin = dp(44);
                dl.topMargin = dp(14);
                dl.bottomMargin = dp(2);
                prog.addView(div, dl);
            }
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(MATCH, WRAP);
            rlp.topMargin = dp(i == 0 ? 16 : 12);
            prog.addView(row, rlp);

            TextView badge = new TextView(this);
            badge.setGravity(Gravity.CENTER);
            badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
            badge.setTypeface(Typeface.DEFAULT_BOLD);
            badge.setText(String.valueOf(i + 1));
            LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(dp(32), dp(32));
            row.addView(badge, blp);
            stepBadge[i] = badge;

            LinearLayout mid = new LinearLayout(this);
            mid.setOrientation(LinearLayout.VERTICAL);
            LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(0, WRAP, 1f);
            mlp.leftMargin = dp(12);
            row.addView(mid, mlp);

            TextView title = text(STEP_TITLES[i], 16, C_TEXT, Typeface.BOLD);
            mid.addView(title, new LinearLayout.LayoutParams(MATCH, WRAP));
            stepTitle[i] = title;

            TextView detail = text("", 12, C_MUTED, Typeface.NORMAL);
            LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(MATCH, WRAP);
            dlp.topMargin = dp(2);
            mid.addView(detail, dlp);
            detail.setVisibility(View.GONE);
            stepDetail[i] = detail;

            TextView status = new TextView(this);
            status.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            status.setTypeface(Typeface.DEFAULT_BOLD);
            status.setGravity(Gravity.CENTER);
            status.setPadding(dp(10), dp(4), dp(10), dp(4));
            LinearLayout.LayoutParams slp2 = new LinearLayout.LayoutParams(WRAP, WRAP);
            slp2.leftMargin = dp(8);
            row.addView(status, slp2);
            stepStatus[i] = status;
        }

        // ── 将要打开的 URL（随解析/刷新更新；可长按选择复制，或点「复制地址」）──
        LinearLayout urlCard = new LinearLayout(this);
        urlCard.setOrientation(LinearLayout.VERTICAL);
        urlCard.setBackground(round(C_CARD, C_CARD_STROKE, 16f));
        urlCard.setPadding(dp(14), dp(10), dp(14), dp(10));
        LinearLayout.LayoutParams urlLp = new LinearLayout.LayoutParams(MATCH, WRAP);
        urlLp.topMargin = dp(14);
        root.addView(urlCard, urlLp);
        LinearLayout urlHead = new LinearLayout(this);
        urlHead.setOrientation(LinearLayout.HORIZONTAL);
        urlHead.setGravity(Gravity.CENTER_VERTICAL);
        urlCard.addView(urlHead, new LinearLayout.LayoutParams(MATCH, WRAP));
        TextView urlTitle = text("将要打开的 URL", 12, C_MUTED, Typeface.BOLD);
        urlHead.addView(urlTitle, lp(0, WRAP, 1f));
        TextView copyBtn = text("复制地址", 12, C_ACCENT, Typeface.BOLD);
        copyBtn.setPadding(dp(10), dp(4), dp(2), dp(4));
        copyBtn.setOnClickListener(v -> copyDisplayedUrl());
        urlHead.addView(copyBtn, new LinearLayout.LayoutParams(WRAP, WRAP));
        urlView = text("（尚未获取：连接后在此显示要打开的 URL）", 12, C_TEXT, Typeface.NORMAL);
        urlView.setTypeface(Typeface.MONOSPACE);
        urlView.setTextIsSelectable(true);
        urlView.setPadding(0, dp(6), 0, 0);
        urlCard.addView(urlView, new LinearLayout.LayoutParams(MATCH, WRAP));

        // ── v0.89：ClawsGO 手机号+短信验证码登录（内嵌网页登录页）+ DeepSeek platform token ──
        LinearLayout acctCard = new LinearLayout(this);
        acctCard.setOrientation(LinearLayout.VERTICAL);
        acctCard.setBackground(round(C_CARD, C_CARD_STROKE, 18f));
        acctCard.setPadding(dp(16), dp(12), dp(16), dp(12));
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(MATCH, WRAP);
        alp.topMargin = dp(14);
        root.addView(acctCard, alp);
        acctCard.addView(text("ClawsGO 登录（手机号 + 短信验证码） / Platform Token", 12, C_MUTED, Typeface.BOLD));

        TextView smsHint = text("打开 ClawsGO 登录页：输手机号 → 发送验证码 → 输验证码登录。成功后 App 自动读取 clawsgo_token 并回填。", 11, C_MUTED, Typeface.NORMAL);
        LinearLayout.LayoutParams smslp = new LinearLayout.LayoutParams(MATCH, WRAP);
        smslp.topMargin = dp(6);
        acctCard.addView(smsHint, smslp);

        TextView loginBtn = text("打开 ClawsGO 登录（手机号 → 验证码）", 14, C_TEXT, Typeface.BOLD);
        loginBtn.setGravity(Gravity.CENTER);
        loginBtn.setPadding(dp(12), dp(10), dp(12), dp(10));
        loginBtn.setBackground(round(C_PRIMARY, C_PRIMARY, 12f));
        loginBtn.setOnClickListener(v -> openGeckoLogin());
        LinearLayout.LayoutParams lbtnp = new LinearLayout.LayoutParams(MATCH, WRAP);
        lbtnp.topMargin = dp(8);
        acctCard.addView(loginBtn, lbtnp);

        // v0.90：最新 GeckoView 内嵌页入口（先做登录页渲染验证）。
        TextView geckoBtn = text("用 GeckoView 打开登录页（测试）", 14, C_TEXT, Typeface.BOLD);
        geckoBtn.setGravity(Gravity.CENTER);
        geckoBtn.setPadding(dp(12), dp(10), dp(12), dp(10));
        geckoBtn.setBackground(round(0xFFE2E8F0, 0xFFE2E8F0, 12f));
        geckoBtn.setOnClickListener(v -> openGeckoLogin());
        LinearLayout.LayoutParams glp = new LinearLayout.LayoutParams(MATCH, WRAP);
        glp.topMargin = dp(8);
        acctCard.addView(geckoBtn, glp);

        TextView ptLabel = text("Platform Token（platform.deepseek.com 的 localStorage.userToken 值；只存本机）", 11, C_MUTED, Typeface.NORMAL);
        LinearLayout.LayoutParams ptlp = new LinearLayout.LayoutParams(MATCH, WRAP);
        ptlp.topMargin = dp(12);
        acctCard.addView(ptLabel, ptlp);
        platformTokenBox = new EditText(this);
        platformTokenBox.setHint("粘贴 platform.deepseek.com 的 userToken");
        platformTokenBox.setHintTextColor(C_DIM);
        platformTokenBox.setTextColor(C_TEXT);
        platformTokenBox.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        platformTokenBox.setSingleLine(true);
        platformTokenBox.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        platformTokenBox.setBackgroundColor(Color.TRANSPARENT);
        platformTokenBox.setPadding(0, dp(8), 0, dp(8));
        try { platformTokenBox.setText(normalizePlatformToken(prefs().getString(KEY_PLATFORM_TOKEN, ""))); } catch (Throwable ignored) {}
        acctCard.addView(platformTokenBox, new LinearLayout.LayoutParams(MATCH, WRAP));
        // v0.93：登录入口已迁到「ClawsGO 登录」「DeepSeek 登录」两个子页，连接页不再堆账号信息。
        acctCard.setVisibility(View.GONE);

        // ── 运行日志（默认折叠；失败时自动展开）──
        LinearLayout logHead = new LinearLayout(this);
        logHead.setOrientation(LinearLayout.HORIZONTAL);
        logHead.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams lhlp = new LinearLayout.LayoutParams(MATCH, WRAP);
        lhlp.topMargin = dp(20);
        root.addView(logHead, lhlp);

        TextView logTitle = text("运行日志", 12, C_MUTED, Typeface.BOLD);
        logTitle.setLetterSpacing(0.08f);
        logHead.addView(logTitle, lp(0, WRAP, 1f));
        logToggle = text("展开 ▾", 12, C_ACCENT, Typeface.NORMAL);
        logToggle.setPadding(dp(8), dp(4), 0, dp(4));
        logHead.addView(logToggle, new LinearLayout.LayoutParams(WRAP, WRAP));
        logToggle.setOnClickListener(v -> {
            logExpanded = !logExpanded;
            applyLogVisibility();
        });

        logScroll = new ScrollView(this);
        logScroll.setBackground(round(C_FIELD, C_CARD_STROKE, 14f));
        logScroll.setVisibility(View.GONE);
        LinearLayout.LayoutParams lslp = new LinearLayout.LayoutParams(MATCH, dp(150));
        lslp.topMargin = dp(8);
        root.addView(logScroll, lslp);

        out = new TextView(this);
        out.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        out.setTextColor(0xFF475569);
        out.setTypeface(Typeface.MONOSPACE);
        out.setPadding(dp(12), dp(10), dp(12), dp(10));
        out.setTextIsSelectable(true);
        out.setLineSpacing(0f, 1.15f);
        logScroll.addView(out, new ScrollView.LayoutParams(MATCH, WRAP));

        // 占位把内容顶到上方，底部按钮悬浮在 appRoot 上
        View spacer = new View(this);
        root.addView(spacer, new LinearLayout.LayoutParams(MATCH, 0, 1f));
        // v0.89：新增登录/platform token/URL 卡片后内容变长，整页可滚动（底部按钮仍悬浮）。
        ScrollView sv = new ScrollView(this);
        sv.setBackgroundColor(C_BG);
        sv.setFillViewport(true);
        sv.addView(root, new ScrollView.LayoutParams(MATCH, WRAP));
        return sv;
    }

    // ══════════════════════════════════════════════════════════════════
    // v0.93：主页面（4 个入口）+ ClawsGO 登录页 + DeepSeek 登录页
    // ══════════════════════════════════════════════════════════════════

    private View navCard(String title, String desc, Runnable onClick) {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setBackground(round(C_CARD, C_CARD_STROKE, 18f));
        c.setPadding(dp(18), dp(16), dp(18), dp(16));
        c.setClickable(true);
        c.setOnClickListener(v -> onClick.run());
        c.addView(text(title, 17, C_TEXT, Typeface.BOLD));
        TextView d = text(desc, 12, C_MUTED, Typeface.NORMAL);
        LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(MATCH, WRAP);
        dlp.topMargin = dp(4);
        c.addView(d, dlp);
        return c;
    }

    private View buildHomeScreen() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(C_BG);
        root.setPadding(dp(20), dp(24), dp(20), dp(40));
        root.addView(text("CloudDSH", 28, C_TEXT, Typeface.BOLD));
        TextView sub = text("云端 DSH · 控制台", 13, C_MUTED, Typeface.NORMAL);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(MATCH, WRAP);
        slp.topMargin = dp(2);
        root.addView(sub, slp);

        LinearLayout.LayoutParams nlp = new LinearLayout.LayoutParams(MATCH, WRAP);
        nlp.topMargin = dp(22);
        root.addView(navCard("① ClawsGO 登录", "手机号 + 短信验证码 · 自动回填 clawsgo Token", () -> showScreen(SCR_CLAWSGO)), nlp);
        LinearLayout.LayoutParams nlp2 = new LinearLayout.LayoutParams(MATCH, WRAP);
        nlp2.topMargin = dp(10);
        root.addView(navCard("② DeepSeek 登录", "platform userToken · 自动创建/轮换 API key", () -> showScreen(SCR_DEEPSEEK)), nlp2);
        LinearLayout.LayoutParams nlp3 = new LinearLayout.LayoutParams(MATCH, WRAP);
        nlp3.topMargin = dp(10);
        root.addView(navCard("③ 云主机连接", "三步连接 · 打开网页端", () -> showScreen(SCR_CONNECT)), nlp3);
        LinearLayout.LayoutParams nlp4 = new LinearLayout.LayoutParams(MATCH, WRAP);
        nlp4.topMargin = dp(10);
        root.addView(navCard("④ key 分配", "已分配 Token 台账 / 用量 / 删除原因", () -> showScreen(SCR_KEYS)), nlp4);
        ScrollView sv = new ScrollView(this);
        sv.setBackgroundColor(C_BG);
        sv.addView(root, new ScrollView.LayoutParams(MATCH, WRAP));
        return sv;
    }

    private TextView backLink() {
        TextView back = text("‹ 主页面", 14, C_ACCENT, Typeface.NORMAL);
        back.setPadding(0, dp(6), dp(12), dp(6));
        back.setOnClickListener(v -> showHomeScreen());
        return back;
    }

    private View buildClawsgoScreen() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(C_BG);
        root.setPadding(dp(20), dp(16), dp(20), dp(40));
        root.addView(backLink(), new LinearLayout.LayoutParams(WRAP, WRAP));
        TextView title = text("ClawsGO 登录", 28, C_TEXT, Typeface.BOLD);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(MATCH, WRAP);
        tlp.topMargin = dp(10);
        root.addView(title, tlp);
        TextView hint = text("用内嵌 GeckoView 打开 ClawsGO 登录页：输手机号 → 发送验证码 → 输验证码登录。成功后自动读 clawsgo Token、回填并开始连接。", 13, C_MUTED, Typeface.NORMAL);
        hint.setLineSpacing(0f, 1.2f);
        LinearLayout.LayoutParams hlp = new LinearLayout.LayoutParams(MATCH, WRAP);
        hlp.topMargin = dp(6);
        root.addView(hint, hlp);
        TextView loginBtn = text("打开 ClawsGO 登录（手机号 → 验证码）", 15, Color.WHITE, Typeface.BOLD);
        loginBtn.setGravity(Gravity.CENTER);
        loginBtn.setPadding(dp(12), dp(14), dp(12), dp(14));
        loginBtn.setBackground(round(C_PRIMARY, Color.TRANSPARENT, 14f));
        loginBtn.setOnClickListener(v -> openGeckoLogin());
        LinearLayout.LayoutParams lbtnp = new LinearLayout.LayoutParams(MATCH, WRAP);
        lbtnp.topMargin = dp(18);
        root.addView(loginBtn, lbtnp);
        clawsgoStateText = text("", 12, C_MUTED, Typeface.NORMAL);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(MATCH, WRAP);
        slp.topMargin = dp(12);
        root.addView(clawsgoStateText, slp);
        return wrapScroll(root);
    }

    private View buildDeepseekScreen() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(C_BG);
        root.setPadding(dp(20), dp(16), dp(20), dp(40));
        root.addView(backLink(), new LinearLayout.LayoutParams(WRAP, WRAP));
        TextView title = text("DeepSeek 登录", 28, C_TEXT, Typeface.BOLD);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(MATCH, WRAP);
        tlp.topMargin = dp(10);
        root.addView(title, tlp);
        TextView hint = text("用内嵌 GeckoView 登录 platform.deepseek.com，自动读取 userToken。App 用它创建 / 删除 API key：云主机 WAITING_KEY 或缺钥时自动创建并发给云端。", 13, C_MUTED, Typeface.NORMAL);
        hint.setLineSpacing(0f, 1.2f);
        LinearLayout.LayoutParams hlp = new LinearLayout.LayoutParams(MATCH, WRAP);
        hlp.topMargin = dp(6);
        root.addView(hint, hlp);
        TextView loginBtn = text("打开 DeepSeek 平台登录（GeckoView）", 15, Color.WHITE, Typeface.BOLD);
        loginBtn.setGravity(Gravity.CENTER);
        loginBtn.setPadding(dp(12), dp(14), dp(12), dp(14));
        loginBtn.setBackground(round(C_PRIMARY, Color.TRANSPARENT, 14f));
        loginBtn.setOnClickListener(v -> openGeckoPlatformLogin());
        LinearLayout.LayoutParams lbtnp = new LinearLayout.LayoutParams(MATCH, WRAP);
        lbtnp.topMargin = dp(18);
        root.addView(loginBtn, lbtnp);
        deepseekStateText = text("", 12, C_MUTED, Typeface.NORMAL);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(MATCH, WRAP);
        slp.topMargin = dp(12);
        root.addView(deepseekStateText, slp);

        TextView ptLabel = text("或手动粘贴 platform userToken（只存本机）", 11, C_MUTED, Typeface.NORMAL);
        LinearLayout.LayoutParams ptlp = new LinearLayout.LayoutParams(MATCH, WRAP);
        ptlp.topMargin = dp(16);
        root.addView(ptLabel, ptlp);
        platformTokenBox = new EditText(this);
        platformTokenBox.setHint("localStorage.userToken");
        platformTokenBox.setHintTextColor(C_DIM);
        platformTokenBox.setTextColor(C_TEXT);
        platformTokenBox.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        platformTokenBox.setSingleLine(true);
        platformTokenBox.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        platformTokenBox.setBackgroundColor(Color.TRANSPARENT);
        platformTokenBox.setPadding(0, dp(8), 0, dp(8));
        try { platformTokenBox.setText(normalizePlatformToken(prefs().getString(KEY_PLATFORM_TOKEN, ""))); } catch (Throwable ignored) {}
        root.addView(platformTokenBox, new LinearLayout.LayoutParams(MATCH, WRAP));
        return wrapScroll(root);
    }

    private View wrapScroll(LinearLayout root) {
        ScrollView sv = new ScrollView(this);
        sv.setBackgroundColor(C_BG);
        sv.setFillViewport(true);
        sv.addView(root, new ScrollView.LayoutParams(MATCH, WRAP));
        return sv;
    }

    /** Token 分配显示界面：上面列表（现在可空），下面由共用底部按钮「打开网页端」承载。 */
    private LinearLayout buildTokenScreen() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(C_BG);
        int padH = dp(20);
        root.setPadding(padH, dp(16), padH, dp(100));

        TextView back = text("‹ 主页面", 14, C_ACCENT, Typeface.NORMAL);
        back.setPadding(0, dp(6), dp(12), dp(6));
        back.setOnClickListener(v -> showHomeScreen());
        root.addView(back, new LinearLayout.LayoutParams(WRAP, WRAP));

        TextView title = text("key 分配", 28, C_TEXT, Typeface.BOLD);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(MATCH, WRAP);
        tlp.topMargin = dp(10);
        root.addView(title, tlp);

        TextView caption = text("已分配的 Token：云端估算用到 ¥0.8~0.9 即回报并轮换新钥；平台用量 >¥1.1 自动删除。下方保留记录与原因。", 12, C_MUTED, Typeface.NORMAL);
        caption.setLineSpacing(0f, 1.2f);
        LinearLayout.LayoutParams capLp = new LinearLayout.LayoutParams(MATCH, WRAP);
        capLp.topMargin = dp(6);
        root.addView(caption, capLp);

        LinearLayout listHead = new LinearLayout(this);
        listHead.setOrientation(LinearLayout.HORIZONTAL);
        listHead.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams lhlp = new LinearLayout.LayoutParams(MATCH, WRAP);
        lhlp.topMargin = dp(22);
        root.addView(listHead, lhlp);
        TextView listTitle = text("已分配列表", 13, C_TEXT, Typeface.BOLD);
        listHead.addView(listTitle, lp(0, WRAP, 1f));
        tokenCount = text("共 0 条", 12, C_MUTED, Typeface.NORMAL);
        listHead.addView(tokenCount, new LinearLayout.LayoutParams(WRAP, WRAP));

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(MATCH, 0, 1f);
        slp.topMargin = dp(10);
        root.addView(scroll, slp);

        tokenList = new LinearLayout(this);
        tokenList.setOrientation(LinearLayout.VERTICAL);
        scroll.addView(tokenList, new ScrollView.LayoutParams(MATCH, WRAP));
        return root;
    }

    private void applyLogVisibility() {
        if (logScroll == null || logToggle == null) return;
        if (logExpanded) {
            logScroll.setVisibility(View.VISIBLE);
            logToggle.setText("收起 ▴");
            logScroll.post(() -> {
                try { logScroll.fullScroll(View.FOCUS_DOWN); } catch (Throwable ignored) {}
            });
        } else {
            logScroll.setVisibility(View.GONE);
            logToggle.setText("展开 ▾");
        }
    }

    private void refreshStepStyle(int i) {
        int st = stepState[i];
        int color, badgeFill, badgeStroke, chipFill, chipStroke, titleColor, detailColor;
        switch (st) {
            case ST_RUNNING:
                color = 0xFF2563EB;
                badgeFill = Color.argb(0x33, 0x3B, 0x82, 0xF6);
                badgeStroke = C_ACCENT;
                chipFill = Color.argb(0x26, 0x3B, 0x82, 0xF6);
                chipStroke = Color.argb(0x66, 0x3B, 0x82, 0xF6);
                titleColor = C_TEXT;
                detailColor = 0xFF475569;
                break;
            case ST_DONE:
                color = 0xFF15803D;
                badgeFill = Color.argb(0x33, 0x22, 0xC5, 0x5E);
                badgeStroke = C_GREEN;
                chipFill = Color.argb(0x26, 0x22, 0xC5, 0x5E);
                chipStroke = Color.argb(0x66, 0x22, 0xC5, 0x5E);
                titleColor = C_TEXT;
                detailColor = C_MUTED;
                break;
            case ST_FAILED:
                color = 0xFFDC2626;
                badgeFill = Color.argb(0x33, 0xEF, 0x44, 0x44);
                badgeStroke = C_RED;
                chipFill = Color.argb(0x26, 0xEF, 0x44, 0x44);
                chipStroke = Color.argb(0x66, 0xEF, 0x44, 0x44);
                titleColor = C_TEXT;
                detailColor = 0xFFB91C1C;
                break;
            default:
                color = C_MUTED;
                badgeFill = 0xFFF1F5F9;
                badgeStroke = 0xFFCBD5E1;
                chipFill = Color.TRANSPARENT;
                chipStroke = C_CARD_STROKE;
                titleColor = 0xFF475569;
                detailColor = C_MUTED;
                break;
        }
        if (stepBadge[i] != null) {
            stepBadge[i].setTextColor(color);
            stepBadge[i].setBackground(circle(badgeFill, badgeStroke));
        }
        if (stepStatus[i] != null) {
            stepStatus[i].setText(ST_TEXT[st]);
            stepStatus[i].setTextColor(color);
            stepStatus[i].setBackground(round(chipFill, chipStroke, 20f));
        }
        if (stepTitle[i] != null) stepTitle[i].setTextColor(titleColor);
        if (stepDetail[i] != null) stepDetail[i].setTextColor(detailColor);
    }

    /** 仅 UI 线程调用。state: ST_PENDING/ST_RUNNING/ST_DONE/ST_FAILED；detail 为空则隐藏副标题。 */
    private void setStep(int i, int state, String detail) {
        if (i < 0 || i >= ST_COUNT) return;
        stepState[i] = state;
        if (detail != null) {
            stepDetail[i].setText(detail);
            stepDetail[i].setVisibility(detail.isEmpty() ? View.GONE : View.VISIBLE);
        }
        refreshStepStyle(i);
        if (state == ST_FAILED && !logExpanded) {
            logExpanded = true;
            applyLogVisibility();
        }
    }

    private void setStepDetail(int i, String detail) {
        if (i < 0 || i >= ST_COUNT) return;
        if (stepState[i] != ST_RUNNING) return;
        stepDetail[i].setText(detail);
        stepDetail[i].setVisibility(detail == null || detail.isEmpty() ? View.GONE : View.VISIBLE);
    }

    private void updateGoButton() {
        if (go == null) return;
        if (currentScreen != SCR_CONNECT && currentScreen != SCR_KEYS) {
            go.setVisibility(View.GONE);
            return;
        }
        go.setVisibility(View.VISIBLE);
        if (refreshing) {
            go.setText("刷新链接中…");
            go.setEnabled(false);
            go.setAlpha(0.55f);
            return;
        }
        if (currentScreen == SCR_KEYS) {
            go.setText("打开网页端");
            go.setEnabled(true);
            go.setAlpha(1f);
        } else if (urlReady) {
            if (!wsConnected) {
                // 终端会话已断：无法刷新 token URL，这一颗按钮恢复为「连接」用于整链重连。
                go.setText("连接");
                go.setEnabled(true);
                go.setAlpha(1f);
            } else {
                go.setText("打开Chrome浏览器");
                go.setEnabled(true);
                go.setAlpha(1f);
            }
        } else if (connecting) {
            go.setText("连接");
            go.setEnabled(false);
            go.setAlpha(0.55f);
        } else {
            go.setText("连接");
            go.setEnabled(true);
            go.setAlpha(1f);
        }
    }

    /** v0.93：切到指定子页（HOME / CONNECT / CLAWSGO / DEEPSEEK / KEYS）。 */
    private void showScreen(int screen) {
        currentScreen = screen;
        onTokenScreen = (screen == SCR_KEYS);
        if (homeRoot != null) homeRoot.setVisibility(screen == SCR_HOME ? View.VISIBLE : View.GONE);
        if (mainRoot != null) mainRoot.setVisibility(screen == SCR_CONNECT ? View.VISIBLE : View.GONE);
        if (tokenRoot != null) tokenRoot.setVisibility(screen == SCR_KEYS ? View.VISIBLE : View.GONE);
        if (clawsgoRoot != null) clawsgoRoot.setVisibility(screen == SCR_CLAWSGO ? View.VISIBLE : View.GONE);
        if (deepseekRoot != null) deepseekRoot.setVisibility(screen == SCR_DEEPSEEK ? View.VISIBLE : View.GONE);
        if (appRoot != null && appRoot.getParent() == null) setContentView(appRoot);
        if (screen == SCR_KEYS) {
            startKeepAlive();
            renderTokens();
            ui.removeCallbacks(countdownTicker);
            ui.postDelayed(countdownTicker, 1000);
        } else {
            ui.removeCallbacks(countdownTicker);
        }
        if (clawsgoStateText != null) {
            String t = prefs().getString(KEY_TOKEN, "");
            clawsgoStateText.setText(t == null || t.isEmpty() ? "当前：未保存 clawsgo Token" : ("当前：已保存 clawsgo Token（" + t.length() + " 位）"));
        }
        if (deepseekStateText != null) {
            String pt = normalizePlatformToken(prefs().getString(KEY_PLATFORM_TOKEN, ""));
            deepseekStateText.setText(pt.isEmpty() ? "当前：未保存 platform userToken" : ("当前：已保存 platform userToken（" + pt.length() + " 位）"));
        }
        updateGoButton();
    }

    private void showHomeScreen() { showScreen(SCR_HOME); }

    /** 兼容旧调用：现在等价于「云主机连接」子页。 */
    private void showMainScreen() { showScreen(SCR_CONNECT); }

    /** 仅 UI 线程调用：切到 key 分配子页。 */
    private void showTokenScreen() { showScreen(SCR_KEYS); }

    private void onPrimaryClicked() {
        if (currentScreen == SCR_KEYS) {
            // Token 分配界面底部按钮「打开网页端」：走原有选择打开方式（记住的浏览器 / 弹窗三选一）。
            openWeb();
            return;
        }
        if (currentScreen != SCR_CONNECT) return;
        if (urlReady) {
            if (!wsConnected) {
                // 终端会话已断：整链重连（beginConnect 会重置步骤与状态）。
                urlReady = false;
                beginConnect();
                return;
            }
            // 第三步就绪：按钮此刻是「打开Chrome浏览器」。先切到 Token 分配页（整个界面切换），
            // 再走与 Token 分配页「打开网页端」完全相同的 openWeb() 路径：先刷新最新 token URL 再打开。
            showTokenScreen();
            openWeb();
            return;
        }
        if (!connecting) beginConnect();
    }

    private void openWeb() {
        if (refreshing) return;
        final String old = url;
        if (old == null || old.isEmpty() || !urlReady) {
            Toast.makeText(this, "DSH 还没有就绪，请先连接", Toast.LENGTH_SHORT).show();
            return;
        }
        if (ws == null || !wsConnected) {
            // 不用旧 URL 硬开：它会显示 Token 过期。返回主界面重新「连接」即可恢复终端。
            Toast.makeText(this, "终端连接已断开，请返回主界面重新连接", Toast.LENGTH_SHORT).show();
            return;
        }
        startRefreshAndOpen(old);
    }

    /**
     * 点「打开网页端」/「打开Chrome浏览器」的真实路径（仅 UI 线程）：
     * 上一次「重跑 up.sh 并等一个与旧 URL 不同的新 URL」在 up.sh 没有换 token 时会白等约 37s，
     * 这很可能就是「按钮没反应」的来源。现在改为直接重读 /tmp/dsh_token.txt：
     * 文件里就是 DSH 当前有效的最新 URL，和旧 URL 相同也照常打开（token 没换说明它仍然有效），
     * 换了新 token 则拿新值。读完（feed → onRefreshUrlReady）再走 chooseOpen。
     */
    private void startRefreshAndOpen(final String old) {
        if (refreshing) return;
        refreshing = true;
        opened = false;   // 重新允许 feed 解析接下来的终端输出
        upSent = true;    // 阻止 maybeStartUpOnPrompt/旧 startUp 再发第二次 up.sh
        upRetried = false;
        polling = true;
        pollCount = 0;
        synchronized (outBuf) { outBuf.setLength(0); }
        pollGen++;        // 旧的轮询定时器全部作废
        log("[refresh] 读取 /tmp/dsh_token.txt 获取最新 token URL");
        updateGoButton();
        sendInput("cat /tmp/dsh_token.txt\n");
        schedulePoll(5000);
    }

    /** 刷新成功（仅 UI 线程）：换成本次新拿到的 URL，再走原有 chooseOpen。 */
    private void onRefreshUrlReady(final String fresh) {
        if (!refreshing) return; // 已被返回键取消
        urlReady = true;
        refreshing = false;
        opened = true;
        polling = false;
        connecting = false;
        String cleanFresh = canonicalDshUrl(fresh);
        if (!isCompleteDshUrl(cleanFresh)) cleanFresh = fresh;
        url = cleanFresh;
        log("[data] onRefreshUrlReady raw url: " + describeBytes(fresh));
        log("[data] onRefreshUrlReady clean url: " + describeBytes(cleanFresh) + " changed=" + !cleanFresh.equals(fresh));
        log("[data] rawUrl原文=" + fresh);
        log("[data] cleanUrl原文=" + cleanFresh);
        setDisplayedUrl(Variant.NOTOKEN ? bareDshUrl(cleanFresh) : cleanFresh);
        log("[refresh] 已拿到最新链接，立即打开");
        if (stepState[2] != ST_DONE) setStep(2, ST_RUNNING, "已获取最新链接，正在打开 DSH…");
        updateGoButton();
        chooseOpen(cleanFresh);
    }

    /** 刷新失败/超时（仅 UI 线程）：不打开旧 URL，按钮恢复可重试。 */
    private void refreshFailed(String msg) {
        refreshing = false;
        polling = false;
        opened = true;    // 丢弃迟到的输出，避免误用
        pollGen++;
        Toast.makeText(this, msg, Toast.LENGTH_SHORT).show();
        log("[refresh] " + msg);
        if (stepState[2] != ST_DONE) setStep(2, ST_FAILED, msg);
        updateGoButton();
    }

    /** 返回键取消刷新（仅 UI 线程）：停止轮询、保持旧状态，下次点击会重新刷新。 */
    private void cancelRefreshIfAny() {
        if (!refreshing) return;
        refreshing = false;
        polling = false;
        opened = true;
        pollGen++;
        log("[refresh] 已取消刷新");
        updateGoButton();
    }

    private void startKeepAlive() {
        try {
            Intent i = new Intent(this, TokenKeeperService.class);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(i); else startService(i);
        } catch (Throwable e) {
            log("前台保活服务启动失败: " + e);
        }
    }

    /** Android 13+ 通知权限：仅用于让前台服务的常驻通知可见（拒绝也不影响连接与保活）。 */
    private void ensureNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                if (checkSelfPermission("android.permission.POST_NOTIFICATIONS") != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1001);
                }
            } catch (Throwable ignored) {}
        }
    }

    private void markOpened(String detail) {
        if (stepState[2] == ST_DONE) {
            setStepDetail(2, detail);
        } else {
            setStep(2, ST_DONE, detail);
        }
    }

    private void markOpenFailed() {
        if (stepState[2] != ST_DONE) setStep(2, ST_FAILED, "打开失败，可点击「打开网页端」重试");
    }

    private void log(final String s) {
        try { android.util.Log.i(TAG, s); } catch (Throwable ignored) {} // 真机可 adb logcat -s ClawsTerm 核对 OPEN / [auto] data=
        appendFlowTranscript(s);
        enqueueUpload(s);
        ui.post(() -> {
            if (out == null) return;
            out.append(s + "\n");
            if (out.length() > 30000) {
                CharSequence tail = out.getText().subSequence(out.length() - 20000, out.length());
                out.setText(tail);
            }
            if (logExpanded && logScroll != null) {
                logScroll.post(() -> {
                    try { logScroll.fullScroll(View.FOCUS_DOWN); } catch (Throwable ignored) {}
                });
            }
        });
    }

    /** 更新主界面「将要打开的 URL」并记住（「复制地址」按钮直接复制这一串）。只在 UI 线程调用。 */
    private void setDisplayedUrl(final String target) {
        displayedUrl = target == null ? "" : target;
        if (urlView != null) {
            urlView.setText(displayedUrl.isEmpty() ? "（尚未获取：连接后在此显示要打开的 URL）" : displayedUrl);
        }
    }

    /** 「复制地址」按钮：把当前将打开的 URL 写进剪贴板（长按 URL 文本也能选择复制）。 */
    private void copyDisplayedUrl() {
        final String t = displayedUrl;
        if (t == null || t.isEmpty()) {
            Toast.makeText(this, "还没有要打开的 URL", Toast.LENGTH_SHORT).show();
            return;
        }
        copyLink(t);
        Toast.makeText(this, "地址已复制", Toast.LENGTH_SHORT).show();
    }

    // ══════════════════════════════════════════════════════════════════
    // v0.89：ClawsGO 手机号/密码登录 → 新的 clawsgo_token 自动填回顶部输入框
    // ══════════════════════════════════════════════════════════════════

    /** v0.90：内嵌 GeckoView 打开 ClawsGO 登录页；token 由内置 WebExtension 从 localStorage 回传。 */
    private void openGeckoLogin() {
        log("[login] 打开内嵌 GeckoView 登录页 https://app.clawsgo.cn/login（手机号 → 短信验证码）");
        geckoTokenSink = tok -> ui.post(() -> {
            if (tok == null || tok.isEmpty()) return;
            prefs().edit().putString(KEY_TOKEN, tok).apply();
            if (tokenBox != null) tokenBox.setText(tok);
            log("[login] 已从 GeckoView WebExtension 收到 clawsgo_token，回填/存 prefs（len=" + tok.length() + "），自动 beginConnect");
            beginConnect();
        });
        try {
            Intent gi = new Intent(this, GeckoActivity.class);
            gi.putExtra("url", "https://app.clawsgo.cn/login");
            startActivity(gi);
        } catch (Throwable e) {
            log("[login] 启动 GeckoActivity 失败: " + e);
        }
    }

    /** v0.93：内嵌 GeckoView 打开 platform.deepseek.com 登录页；userToken 由 WebExtension 回传。 */
    private void openGeckoPlatformLogin() {
        log("[login] 打开内嵌 GeckoView 的 DeepSeek 平台登录页 https://platform.deepseek.com/sign_in");
        geckoPlatformTokenSink = tok -> ui.post(() -> {
            String pt = normalizePlatformToken(tok);
            if (pt == null || pt.isEmpty()) return;
            prefs().edit().putString(KEY_PLATFORM_TOKEN, pt).apply();
            if (platformTokenBox != null) platformTokenBox.setText(pt);
            log("[login] 已从 GeckoView WebExtension 收到 platform userToken（len=" + pt.length() + "），存 prefs；自动进入 token 流程");
            if (deepseekStateText != null) deepseekStateText.setText("当前：已保存 platform userToken（" + pt.length() + " 位）");
            showMainScreen();
            if (tokenAgentSecret == null || tokenAgentSecret.isEmpty() || !urlReady) {
                beginConnect();
            } else {
                log("[login] 当前已连接：下一轮 /__token/status 将自动 create platform key → POST /__token/key");
            }
        });
        try {
            Intent gi = new Intent(this, GeckoActivity.class);
            gi.putExtra("url", "https://platform.deepseek.com/sign_in");
            startActivity(gi);
        } catch (Throwable e) {
            log("[login] 启动 DeepSeek 平台登录页失败: " + e);
        }
    }

    private void doLogin() {
        String phone = loginPhoneBox == null ? "" : loginPhoneBox.getText().toString().trim().replace(" ", "").replace("-", "");
        final String pwd = loginPasswordBox == null ? "" : loginPasswordBox.getText().toString();
        if (phone.isEmpty() || pwd.isEmpty()) {
            Toast.makeText(this, "请填手机号和密码", Toast.LENGTH_SHORT).show();
            return;
        }
        if (phone.startsWith("+86")) { /* ok */ }
        else if (phone.startsWith("+")) { Toast.makeText(this, "目前只支持 +86 手机号", Toast.LENGTH_SHORT).show(); return; }
        else phone = "+86" + phone;
        final String phoneArg = phone;
        try { prefs().edit().putString(KEY_LOGIN_PHONE, phoneArg).apply(); } catch (Throwable ignored) {}
        log("[login] 开始 ClawsGO 手机号密码登录（号码 " + phoneArg.length() + " 位，号码/密码均不打印）");
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL("https://api.clawsgo.cn/api/auth/sign-in/phone-number").openConnection();
                c.setConnectTimeout(8000);
                c.setReadTimeout(15000);
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                c.setRequestProperty("Origin", "https://app.clawsgo.cn");
                c.setRequestProperty("Referer", "https://app.clawsgo.cn/");
                c.setRequestProperty("User-Agent", "Mozilla/5.0");
                JSONObject body = new JSONObject();
                body.put("phoneNumber", phoneArg);
                body.put("password", pwd);
                byte[] data = body.toString().getBytes(StandardCharsets.UTF_8);
                OutputStream os = c.getOutputStream();
                try { os.write(data); } finally { try { os.close(); } catch (Throwable ignored) {} }
                int code = c.getResponseCode();
                String newToken = c.getHeaderField("set-auth-token");
                InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
                StringBuilder sb = new StringBuilder();
                if (in != null) {
                    BufferedReader br = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
                    String line;
                    while ((line = br.readLine()) != null) sb.append(line);
                    br.close();
                }
                JSONObject jo = null;
                try { jo = new JSONObject(sb.toString()); } catch (Throwable ignored) {}
                if (newToken == null || newToken.trim().isEmpty()) {
                    if (jo != null) newToken = jo.optString("token", "");
                }
                newToken = newToken == null ? "" : newToken.trim();
                String msg = jo == null ? sb.toString() : jo.optString("message", jo.optString("msg", ""));
                log("[login] HTTP " + code + " tokenLen=" + newToken.length() + (msg.isEmpty() ? "" : (" msg=" + msg)));
                if (code == 200 && !newToken.isEmpty()) {
                    final String tok = newToken;
                    prefs().edit().putString(KEY_TOKEN, tok).apply();
                    ui.post(() -> {
                        if (tokenBox != null) tokenBox.setText(tok);
                        Toast.makeText(MainActivity.this, "登录成功，已填入 clawsgo Token", Toast.LENGTH_SHORT).show();
                    });
                    log("[login] 成功：新 clawsgo Token 已存入并自动填回顶部输入框（len=" + tok.length() + "）");
                } else {
                    final String emsg = msg.isEmpty() ? ("HTTP " + code) : msg;
                    ui.post(() -> Toast.makeText(MainActivity.this, "登录失败：" + emsg, Toast.LENGTH_LONG).show());
                }
            } catch (Throwable e) {
                log("[login] 异常: " + e);
                ui.post(() -> Toast.makeText(MainActivity.this, "登录异常: " + e, Toast.LENGTH_LONG).show());
            } finally {
                if (c != null) { try { c.disconnect(); } catch (Throwable ignored) {} }
            }
        }, "claws-login").start();
    }

    // ══════════════════════════════════════════════════════════════════
    // v0.89：token-agent /__token/* 轮询 + 本地 Token 生命周期
    //   云端 /status.spentCny 到 0.8/0.9 → REPORTED → 建新 key → POST /__token/key
    //   platform usage 巡检 > ¥1.1 → edit_api_keys delete
    // ══════════════════════════════════════════════════════════════════

    private static String fmt2(double v) { return String.format(Locale.ROOT, "%.4f", v); }

    private static String normalizePlatformToken(String s) {
        if (s == null) return "";
        s = s.trim();
        if (s.length() >= 2 && s.startsWith("\"") && s.endsWith("\"")) s = s.substring(1, s.length() - 1).trim();
        if (s.startsWith("{")) {
            try {
                JSONObject j = new JSONObject(s);
                String v = j.optString("value", j.optString("token", ""));
                if (!v.isEmpty()) return v.trim();
            } catch (Throwable ignored) {}
        }
        return s;
    }

    /** 连接/拿到 DSH URL 之后：从终端读 /tmp/token_agent.secret，随后每 2s 轮询 /__token/status。 */
    private void startTokenAgentAfterLink() {
        try {
            String u = url;
            if (u == null || u.isEmpty()) return;
            String b = u.replace("://3300-", "://3400-");
            int scheme = b.indexOf("://");
            if (scheme < 0) return;
            int slash = b.indexOf('/', scheme + 3);
            if (slash > 0) b = b.substring(0, slash);
            tokenAgentGen++;
            tokenAgentBase = b;
            tokenAgentSecret = "";
            awaitingAgentSecret = true;
            lastAgentState = "";
            lastAgentEpoch = -1;
            agentStatusFails = 0;
            final int gen = tokenAgentGen;
            log("[token] 读取 /tmp/token_agent.secret 并准备 /__token/status 轮询 base=" + b);
            sendInput("cat /tmp/token_agent.secret\n");
            scheduleSecretRetry(gen, 1);
        } catch (Throwable t) {
            log("[token] 启动 token-agent 轮询失败: " + t);
        }
    }

    private void scheduleSecretRetry(final int gen, final int attempt) {
        ui.postDelayed(() -> {
            if (gen != tokenAgentGen || !awaitingAgentSecret || attempt > 3) return;
            log("[token] 尚未拿到 secret，重试 cat（第 " + attempt + " 次）");
            sendInput("cat /tmp/token_agent.secret\n");
            scheduleSecretRetry(gen, attempt + 1);
        }, 4000L);
    }

    /** 从终端输出里抓 token_agent.secret（只在 awaiting 时）；返回 true 表示这条输出不要原样写日志。 */
    private boolean captureAgentSecret(String s) {
        if (!awaitingAgentSecret || s == null) return false;
        try {
            for (String line : s.split("[\\r\\n]+")) {
                String t = line.trim();
                if (t.length() >= 16 && t.length() <= 200 && t.matches("[A-Za-z0-9_\\-]+")) {
                    tokenAgentSecret = t;
                    awaitingAgentSecret = false;
                    log("[token] token_agent.secret 已读取（长度 " + t.length() + "，内容不打印）");
                    final int gen = tokenAgentGen;
                    ui.post(() -> beginAgentPolling(gen));
                    return true;
                }
            }
            return s.contains("cat /tmp/token_agent.secret") || s.contains("token_agent.secret");
        } catch (Throwable t) {
            return false;
        }
    }

    private void beginAgentPolling(final int gen) {
        if (gen != tokenAgentGen) return;
        log("[token] 开始轮询 /__token/status（每 2s）");
        ui.postDelayed(() -> tokenAgentPoll(gen), 300L);
        // v0.90：拿到 secret 后先取 3300 前门滚动码，再打开 /__door/enter（302 到带 token 的 DSH URL）。
        requestDoorOpening(gen);
    }

    /** v0.90：secret 到手后为当前 DSH URL 取一次 phone 滚动码并由 Chrome 打开 /__door/enter。 */
    private void requestDoorOpening(final int gen) {
        if (gen != tokenAgentGen) return;
        final String u = url;
        if (u == null || !isCompleteDshUrl(u)) return;
        // 注意：feed() 在解析到 URL 时已把 opened 置 true（表示 URL 已就绪），不能用它判断是否已打开。
        performDoorOpen(u, "自动路径");
    }

    /**
     * v0.90：GET 3400 /__token/door/code?client=phone（带 X-Token-Agent-Secret）→
     * ACTION_VIEW https://3300-.../__door/enter?client=phone&code=<>&next=<urlenc(/?token=...)>
     * door 验码 → 302 + Set-Cookie dsh_door=phone:<code>，之后浏览器自动带 cookie。
     */
    private void performDoorOpen(final String targetUrl, final String why) {
        final String secret = tokenAgentSecret;
        final String base = tokenAgentBase;
        if (secret == null || secret.isEmpty() || base == null || base.isEmpty()) {
            log("[door] 还没有 token-agent secret，无法取码；等待 secret 后再开");
            return;
        }
        new Thread(() -> {
            try {
                JSONObject r = DshTokenAgent.doorCode(base, secret);
                final String code = r.optString("code", "");
                final int counter = r.optInt("counter", -1);
                if (code.isEmpty()) throw new Exception("door code 为空");
                Uri tu = Uri.parse(targetUrl);
                String nextPath = Variant.NOTOKEN ? "/" : (tu.getEncodedPath() == null || tu.getEncodedPath().isEmpty() ? "/" : tu.getEncodedPath());
                if (!Variant.NOTOKEN && tu.getEncodedQuery() != null) nextPath += "?" + tu.getEncodedQuery();
                String origin = tu.getScheme() + "://" + tu.getEncodedAuthority();
                final String enter = origin + "/__door/enter?client=phone&code=" + Uri.encode(code) + "&next=" + Uri.encode(nextPath);
                log("[door] 取码成功 counter=" + counter + " codeLen=" + code.length() + " → /__door/enter（client=phone）");
                ui.post(() -> {
                    log("[door] ACTION_VIEW 打开前门（" + why + "），302 带 Cookie 后进 DSH");
                    setDisplayedUrl(enter);
                    openDirectChromium(enter, "door-" + why);
                });
            } catch (Throwable e) {
                log("[door] 取码/打开失败: " + e.getMessage());
                ui.post(() -> Toast.makeText(MainActivity.this, "前门取码失败: " + e.getMessage(), Toast.LENGTH_LONG).show());
            }
        }, "claws-door").start();
    }

    private void tokenAgentPoll(final int gen) {
        if (gen != tokenAgentGen) return;
        final String base = tokenAgentBase;
        final String secret = tokenAgentSecret;
        if (base.isEmpty() || secret.isEmpty()) return;
        new Thread(() -> {
            Throwable err = null;
            JSONObject st = null;
            try { st = DshTokenAgent.status(base, secret); }
            catch (Throwable t) { err = t; }
            final Throwable ferr = err;
            final JSONObject fst = st;
            if (gen == tokenAgentGen) {
                if (ferr != null) {
                    agentStatusFails++;
                    if (agentStatusFails == 1 || agentStatusFails % 10 == 0) log("[token] /__token/status 失败: " + ferr.getMessage());
                } else {
                    agentStatusFails = 0;
                    try { handleAgentStatus(gen, fst); } catch (Throwable t) { log("[token] handle status error: " + t); }
                }
            }
            ui.postDelayed(() -> tokenAgentPoll(gen), 2000L);
        }, "claws-token-status").start();
    }

    /** 云端 /status 的处理（后台线程；TokenKeeper 线程安全，log() 自己 post 到 UI）。 */
    private void handleAgentStatus(int gen, JSONObject st) {
        if (gen != tokenAgentGen || st == null) return;
        String state = st.optString("state", "");
        boolean hasKey = st.optBoolean("hasKey", false);
        String keyFp = st.optString("keyFp", "");
        long epoch = st.optLong("reportEpoch", 0);
        double spent = st.optDouble("spentCny", 0d);
        double threshold = st.optDouble("reportThreshold", 0.8d);
        String reason = st.optString("reason", "");
        if (!state.equals(lastAgentState)) {
            log("[token] /__token/status state=" + state + " hasKey=" + hasKey + " keyFp=" + keyFp + " epoch=" + epoch
                    + " spentCny=" + fmt2(spent) + " threshold=" + threshold + " reason=" + reason);
            lastAgentState = state;
        }
        if (epoch != lastAgentEpoch) {
            log("[token] reportEpoch " + lastAgentEpoch + " → " + epoch + "（state=" + state + " reason=" + reason + "）");
            lastAgentEpoch = epoch;
        }
        TokenKeeper tk = TokenKeeper.get(this);
        List<TokenKeeper.Record> snap = tk.snapshot();
        for (TokenKeeper.Record r : snap) {
            if (!r.isDeleted() && !keyFp.isEmpty() && keyFp.equals(r.keyFp) && Math.abs(r.spentCny - spent) > 0.0005) {
                tk.reportSpend(r.id, spent);
            }
        }
        if ("ACTIVE".equals(state)) {
            maybePlatformAudit();
            return;
        }
        if ("REPORTED".equals(state) || "WAITING_KEY".equals(state)) {
            if ("REPORTED".equals(state) && !keyFp.isEmpty()) {
                snap = tk.snapshot();
                for (TokenKeeper.Record r : snap) {
                    if (r.isActive() && keyFp.equals(r.keyFp)) {
                        tk.markRetired(r.id, "云端回报 " + reason + "（¥" + fmt2(spent) + "/阈值 " + threshold + "），已换新钥；等平台用量 >¥1.1 删除");
                        log("[token] 云端回报 " + fmt2(spent) + "（阈值 " + threshold + "）：收下旧钥 masked=" + r.masked + " fp=" + keyFp);
                    }
                }
            }
            snap = tk.snapshot();
            TokenKeeper.Record cand = null;
            for (TokenKeeper.Record r : snap) {
                if (r.isActive() && !r.rawKey.isEmpty() && !r.keyFp.equals(keyFp)) { cand = r; break; }
            }
            if (cand == null) {
                cand = createPlatformKeyBlocking();
                if (cand == null) { maybePlatformAudit(); return; }
            }
            try {
                JSONObject resp = DshTokenAgent.setKey(tokenAgentBase, tokenAgentSecret, cand.rawKey);
                log("[token] POST /__token/key → ok=" + resp.optBoolean("ok", false) + " state=" + resp.optString("state")
                        + " keyFp=" + resp.optString("keyFp") + " keySeq=" + resp.optInt("keySeq")
                        + " unchanged=" + resp.optBoolean("unchanged", false) + " newKeyMasked=" + cand.masked);
                lastAgentState = "";
                cleanupOldKeys(tk, cand.id);
            } catch (Throwable e) {
                String msg = String.valueOf(e.getMessage());
                log("[token] POST /__token/key 失败: " + msg);
                if (msg.contains("409") || msg.contains("stale_key")) {
                    tk.markRetired(cand.id, "云端拒绝：stale_key（此 key 已被云端用过）");
                }
            }
        }
        maybePlatformAudit();
    }

    /**
     * 用户新规则（2026-12-19）：每次成功发新 key 后，未删的旧 key 只保留最新 3 把（含新 key），
     * 其余按 issuedAt 从旧到新逐个 platform delete；成功后台账标 deleted 并保留原因。
     */
    private void cleanupOldKeys(TokenKeeper tk, String newestId) {
        try {
            String pt = normalizePlatformToken(prefs().getString(KEY_PLATFORM_TOKEN, ""));
            if (pt.isEmpty()) return;
            List<TokenKeeper.Record> snap = tk.snapshot();
            List<TokenKeeper.Record> alive = new ArrayList<>();
            for (TokenKeeper.Record r : snap) if (!r.isDeleted()) alive.add(r);
            if (alive.size() <= 3) return;
            java.util.Collections.sort(alive, (a, b) -> Long.compare(b.issuedAt, a.issuedAt));
            for (int i = 3; i < alive.size(); i++) {
                TokenKeeper.Record r = alive.get(i);
                if (r.id.equals(newestId)) continue;
                if (r.trackingId.isEmpty() || r.sensitiveId.isEmpty()) continue;
                try {
                    DeepSeekPlatform.deleteApiKey(pt, r.sensitiveId, r.createdAtSec, r.trackingId);
                    tk.markDeleted(r.id, TokenKeeper.REASON_CLEANUP);
                    log("[token] 旧钥清理：活跃>3 → 已 delete masked=" + r.masked + " name=" + r.name);
                } catch (Throwable e) {
                    log("[token] 旧钥清理 delete 失败 masked=" + r.masked + ": " + e.getMessage());
                }
            }
        } catch (Throwable t) {
            log("[token] 旧钥清理异常: " + t);
        }
    }

    /** 建一把新的 platform API key 并登记台账；没有 platform token / 失败返回 null（下轮再试）。 */
    private TokenKeeper.Record createPlatformKeyBlocking() {
        String pt = prefs().getString(KEY_PLATFORM_TOKEN, "");
        pt = normalizePlatformToken(pt);
        if (pt.isEmpty()) {
            if (!"no_platform_token".equals(lastPlatformErr))
                log("[token] 需要新 key，但没有填 platform token（在主界面粘贴 platform.deepseek.com 的 userToken 后重新连接）");
            lastPlatformErr = "no_platform_token";
            return null;
        }
        try {
            String name = "cdsh-" + Long.toString(System.currentTimeMillis(), 36);
            String projectId = null;
            try { projectId = DeepSeekPlatform.getDefaultProjectId(pt); }
            catch (Throwable t) { log("[token] project/list 失败（继续不带 project_id 试）: " + t.getMessage()); }
            JSONObject ak = DeepSeekPlatform.createApiKey(pt, name, projectId);
            String raw = ak.optString("sensitive_id", "");
            if (raw.isEmpty()) raw = ak.optString("key", "");
            if (raw.isEmpty()) throw new Exception("create api_key 响应没有 sensitive_id");
            long createdAt = ak.optLong("created_at", System.currentTimeMillis() / 1000);
            String tid = ak.optString("tracking_id", "");
            String fp = DshTokenAgent.fingerprint(raw);
            TokenKeeper.Record rec = TokenKeeper.get(this).allocateKey(raw, name, fp, tid, raw, createdAt);
            log("[token] 已创建新 platform key name=" + name + " masked=" + rec.masked + " fp=" + fp + " createdAt=" + createdAt);
            lastPlatformErr = "";
            return rec;
        } catch (Throwable e) {
            String msg = String.valueOf(e.getMessage());
            if (!msg.equals(lastPlatformErr)) log("[token] 创建 platform key 失败: " + msg);
            lastPlatformErr = msg;
            return null;
        }
    }

    /** 本地硬闸：每 ~15s 用 platform token 查每把未删 key 的 CNY 用量，>¥1.1 → edit_api_keys delete → 台账 deleted。 */
    private void maybePlatformAudit() {
        long now = System.currentTimeMillis();
        if (platformBusy) return;
        if (now - lastUsageAuditMs < 15000L) return;
        String pt = normalizePlatformToken(prefs().getString(KEY_PLATFORM_TOKEN, ""));
        if (pt.isEmpty()) return;
        platformBusy = true;
        lastUsageAuditMs = now;
        final String token = pt;
        final long nowSec = now / 1000L;
        new Thread(() -> {
            try {
                List<TokenKeeper.Record> snap = TokenKeeper.get(this).snapshot();
                for (TokenKeeper.Record r : snap) {
                    if (r.isDeleted() || r.trackingId.isEmpty()) continue;
                    try {
                        long start = r.createdAtSec > 0 ? r.createdAtSec - 2 : (r.issuedAt / 1000 - 5);
                        double spent = DeepSeekPlatform.usageCostCny(token, r.trackingId, start, nowSec);
                        if (spent > TokenKeeper.COST_LIMIT_CNY) {
                            try {
                                DeepSeekPlatform.deleteApiKey(token, r.sensitiveId, r.createdAtSec, r.trackingId);
                                log("[token] platform usage ¥" + fmt2(spent) + " > ¥1.1 → 已 delete masked=" + r.masked);
                                TokenKeeper.get(this).reportSpend(r.id, spent);
                            } catch (Throwable e) {
                                log("[token] 删除超限 key 失败 masked=" + r.masked + ": " + e.getMessage());
                            }
                        } else if (spent > 0) {
                            boolean ch = TokenKeeper.get(this).reportSpend(r.id, spent);
                            if (ch) log("[token] platform usage masked=" + r.masked + " ¥" + fmt2(spent) + " / ¥1.1");
                        }
                    } catch (Throwable e) {
                        String msg = String.valueOf(e.getMessage());
                        if (!msg.equals(lastPlatformErr)) log("[token] usage 查询失败 masked=" + r.masked + ": " + msg);
                        lastPlatformErr = msg;
                    }
                }
            } catch (Throwable ignored) {
            } finally {
                platformBusy = false;
            }
        }, "claws-usage-audit").start();
    }

    // ══════════════════════════════════════════════════════════════════
    // 日志上报（v0.83）：关键步骤 + [data]/[auto] 整行 POST 到局域网小站
    // ══════════════════════════════════════════════════════════════════

    /** 每次 POST 的 body 头都带版本号。 */
    private String versionLabel() {
        try {
            android.content.pm.PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            return "CloudDSH v" + pi.versionName + " (" + pi.versionCode + ")";
        } catch (Throwable t) {
            return "CloudDSH v?";
        }
    }

    private String logEndpoint() {
        try {
            String v = prefs().getString(KEY_LOG_URL, "");
            if (v != null && !v.trim().isEmpty()) return v.trim();
        } catch (Throwable ignored) {}
        return DEFAULT_LOG_URL;
    }

    /** 每次 beginConnect 清空当前流程转录（自动打开后整份快照与流式队列都从这里来）。 */
    private void startFlowTranscript() {
        synchronized (flowLock) {
            flowTranscript.setLength(0);
            flowTranscript.append("=== flow start ").append(versionLabel()).append(" t=").append(System.currentTimeMillis()).append(" ===\n");
        }
    }

    private void appendFlowTranscript(String s) {
        try {
            synchronized (flowLock) {
                flowTranscript.append(s).append('\n');
                if (flowTranscript.length() > 200000) flowTranscript.delete(0, flowTranscript.length() - 120000);
            }
        } catch (Throwable ignored) {}
    }

    /** 一行日志排进上传队列；队列非空且没有上传线程时起一条后台线程。失败全吞，不影响主流程。 */
    private void enqueueUpload(String line) {
        try {
            synchronized (uploadLock) {
                uploadQueue.append(line).append('\n');
                if (uploadWorkerOn) return;
                uploadWorkerOn = true;
            }
            Thread t = new Thread(this::uploadLoop, "claws-log-up");
            t.setDaemon(true);
            t.start();
        } catch (Throwable ignored) {}
    }

    private void uploadLoop() {
        while (true) {
            try { Thread.sleep(600L); } catch (InterruptedException e) { synchronized (uploadLock) { uploadWorkerOn = false; } return; }
            String batch;
            synchronized (uploadLock) {
                if (uploadQueue.length() == 0) { uploadWorkerOn = false; return; }
                batch = uploadQueue.toString();
                uploadQueue.setLength(0);
            }
            String head = "=== " + versionLabel() + " t=" + System.currentTimeMillis() + " ===\n";
            postPlainText(logEndpoint(), head + batch);
        }
    }

    /** 自动打开后单独整份 POST 一次本流程转录（关键步骤、[data]/[auto] 整行、raw/clean URL 原文都在里面）。 */
    private void uploadFlowSnapshot(final String stage) {
        final String snapshot;
        synchronized (flowLock) { snapshot = flowTranscript.toString(); }
        if (snapshot.isEmpty()) return;
        Thread t = new Thread(() -> postPlainText(logEndpoint(),
                "=== " + versionLabel() + " snapshot(" + stage + ") t=" + System.currentTimeMillis() + " ===\n" + snapshot),
                "claws-log-snap");
        t.setDaemon(true);
        t.start();
    }

    /** 纯文本 POST 到日志小站；超时短、全 catch（后台线程调用）。 */
    private int postPlainText(String endpoint, String body) {
        HttpURLConnection c = null;
        int code = -1;
        try {
            byte[] data = body.getBytes(StandardCharsets.UTF_8);
            c = (HttpURLConnection) new URL(endpoint).openConnection();
            c.setConnectTimeout(3000);
            c.setReadTimeout(4000);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "text/plain; charset=utf-8");
            c.setFixedLengthStreamingMode(data.length);
            OutputStream os = c.getOutputStream();
            try { os.write(data); } finally { try { os.close(); } catch (Throwable ignored) {} }
            code = c.getResponseCode();
            if (code < 200 || code >= 300) android.util.Log.w(TAG, "[upload] HTTP " + code + " bytes=" + data.length + " endpoint=" + endpoint);
        } catch (Throwable t) {
            try { android.util.Log.w(TAG, "[upload] 失败（不影响主流程）: " + t); } catch (Throwable ignored) {}
        } finally {
            if (c != null) { try { c.disconnect(); } catch (Throwable ignored) {} }
        }
        return code;
    }

    // ══════════════════════════════════════════════════════════════════
    // 二、Token 分配列表渲染 + 倒计时
    // ══════════════════════════════════════════════════════════════════

    private final BroadcastReceiver tokenReceiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (onTokenScreen) renderTokens();
        }
    };

    private final Runnable countdownTicker = new Runnable() {
        @Override public void run() {
            if (!onTokenScreen) return;
            updateCountdowns();
            ui.postDelayed(this, 1000);
        }
    };

    private void renderTokens() {
        if (tokenList == null) return;
        List<TokenKeeper.Record> list;
        try { list = TokenKeeper.get(this).snapshot(); } catch (Throwable t) { list = new ArrayList<>(); }
        tokenRows.clear();
        tokenList.removeAllViews();
        tokenCount.setText("共 " + list.size() + " 条");
        if (list.isEmpty()) {
            LinearLayout empty = new LinearLayout(this);
            empty.setOrientation(LinearLayout.VERTICAL);
            empty.setGravity(Gravity.CENTER_HORIZONTAL);
            empty.setBackground(round(C_CARD, C_CARD_STROKE, 18f));
            empty.setPadding(dp(20), dp(56), dp(20), dp(56));
            TextView icon = text("◇", 30, C_DIM, Typeface.NORMAL);
            icon.setGravity(Gravity.CENTER);
            empty.addView(icon, new LinearLayout.LayoutParams(MATCH, WRAP));
            TextView t1 = text("暂无已分配的 Token", 15, 0xFF64748B, Typeface.BOLD);
            t1.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams l1 = new LinearLayout.LayoutParams(MATCH, WRAP);
            l1.topMargin = dp(10);
            empty.addView(t1, l1);
            TextView t2 = text("连接成功后，新分配的 Token 会显示在这里", 12, C_DIM, Typeface.NORMAL);
            t2.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams l2 = new LinearLayout.LayoutParams(MATCH, WRAP);
            l2.topMargin = dp(6);
            empty.addView(t2, l2);
            tokenList.addView(empty, new LinearLayout.LayoutParams(MATCH, WRAP));
            return;
        }
        long now = System.currentTimeMillis();
        for (TokenKeeper.Record r : list) tokenList.addView(buildTokenRow(r, now));
    }

    private View buildTokenRow(final TokenKeeper.Record r, long now) {
        boolean active = r.isActive();
        boolean retired = "retired".equals(r.state);
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(round(C_CARD, active ? 0xFF93C5FD : C_CARD_STROKE, 16f));
        card.setPadding(dp(16), dp(14), dp(16), dp(14));
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(MATCH, WRAP);
        clp.bottomMargin = dp(10);
        card.setLayoutParams(clp);

        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        card.addView(top, new LinearLayout.LayoutParams(MATCH, WRAP));

        // 「已分配Token SK-…****」：尾部一律星号隐藏
        TextView main = text("已分配Token " + r.masked, 15, (active || retired) ? C_TEXT : 0xFF94A3B8, Typeface.BOLD);
        if (!active && !retired) main.setPaintFlags(main.getPaintFlags() | Paint.STRIKE_THRU_TEXT_FLAG);
        top.addView(main, lp(0, WRAP, 1f));

        if (active || retired) {
            TextView pill = text(active ? "有效" : "已轮换", 11, active ? C_GREEN : C_MUTED, Typeface.BOLD);
            pill.setPadding(dp(8), dp(3), dp(8), dp(3));
            pill.setBackground(round(active ? Color.argb(0x22, 0x22, 0xC5, 0x5E) : 0xFFF1F5F9,
                    active ? Color.argb(0x55, 0x22, 0xC5, 0x5E) : 0xFFCBD5E1, 20f));
            LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(WRAP, WRAP);
            plp.leftMargin = dp(8);
            top.addView(pill, plp);

            TextView countdown = text("", 12, C_MUTED, Typeface.NORMAL);
            LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(MATCH, WRAP);
            dlp.topMargin = dp(6);
            card.addView(countdown, dlp);
            TokenRowView rv = new TokenRowView();
            rv.id = r.id;
            rv.issuedAt = r.issuedAt;
            rv.spentCny = r.spentCny;
            rv.countdown = countdown;
            tokenRows.add(rv);
            countdown.setText("已用 ¥" + fmt2(r.spentCny) + "（> ¥1.1 删除）");
        } else {
            LinearLayout sec = new LinearLayout(this);
            sec.setOrientation(LinearLayout.HORIZONTAL);
            sec.setGravity(Gravity.CENTER_VERTICAL);
            LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(MATCH, WRAP);
            slp.topMargin = dp(8);
            card.addView(sec, slp);

            TextView del = text("删除", 12, C_RED, Typeface.BOLD);
            del.setPadding(dp(8), dp(3), dp(8), dp(3));
            del.setBackground(round(Color.argb(0x26, 0xEF, 0x44, 0x44), Color.argb(0x66, 0xEF, 0x44, 0x44), 20f));
            sec.addView(del, new LinearLayout.LayoutParams(WRAP, WRAP));

            TextView reason = text("原因：" + (r.reason == null ? "" : r.reason), 12, 0xFFB91C1C, Typeface.NORMAL);
            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(WRAP, WRAP);
            rlp.leftMargin = dp(8);
            sec.addView(reason, rlp);
        }
        return card;
    }

    private static String formatRemain(long ms) {
        long sec = Math.max(0L, (ms + 999L) / 1000L);
        return String.format(Locale.ROOT, "%02d:%02d", sec / 60L, sec % 60L);
    }

    private void updateCountdowns() {
        long now = System.currentTimeMillis();
        for (TokenRowView rv : tokenRows) {
            if (rv.countdown == null) continue;
            rv.countdown.setText("已用 ¥" + fmt2(rv.spentCny) + "（> ¥1.1 删除）");
        }
    }

    @Override protected void onStart() {
        super.onStart();
        if (!receiverOn) {
            try {
                registerReceiver(tokenReceiver, new IntentFilter(TokenKeeper.ACTION_CHANGED));
                receiverOn = true;
            } catch (Throwable ignored) {}
        }
        if (onTokenScreen) {
            ui.removeCallbacks(countdownTicker);
            ui.postDelayed(countdownTicker, 1000);
        }
    }

    @Override protected void onStop() {
        ui.removeCallbacks(countdownTicker);
        if (receiverOn) {
            try { unregisterReceiver(tokenReceiver); } catch (Throwable ignored) {}
            receiverOn = false;
        }
        super.onStop();
    }

    @Override public void onBackPressed() {
        if (currentScreen != SCR_HOME) {
            if (onTokenScreen) cancelRefreshIfAny();
            showHomeScreen();
            return;
        }
        if (loginWeb != null) {
            android.webkit.WebView w = loginWeb;
            loginWeb = null;
            try { w.destroy(); } catch (Throwable ignored) {}
            showHomeScreen();
            return;
        }
        super.onBackPressed();
    }

    // ══════════════════════════════════════════════════════════════════
    // 三、原有连接逻辑（尽量原样保留，只加步骤状态、重连代次与保活）
    // ══════════════════════════════════════════════════════════════════

    /** 点「连接」：仅 UI 线程调用。重置流程 → 前台保活 → 后台线程 connect()。 */
    private void beginConnect() {
        if (connecting || urlReady) return;
        String tk = tokenBox.getText().toString().trim();
        prefs().edit().putString(KEY_TOKEN, tk).apply();
        try {
            if (logBox != null) {
                String ep = logBox.getText().toString().trim();
                prefs().edit().putString(KEY_LOG_URL, ep.isEmpty() ? DEFAULT_LOG_URL : ep).apply();
            }
            if (platformTokenBox != null) {
                prefs().edit().putString(KEY_PLATFORM_TOKEN, platformTokenBox.getText().toString().trim()).apply();
            }
            if (loginPhoneBox != null) {
                String ph = loginPhoneBox.getText().toString().trim();
                if (!ph.isEmpty()) prefs().edit().putString(KEY_LOGIN_PHONE, ph).apply();
            }
        } catch (Throwable ignored) {}
        startFlowTranscript();
        log("[flow] beginConnect " + versionLabel() + " endpoint=" + logEndpoint());
        setDisplayedUrl(null);
        if (tk.isEmpty()) { openGeckoLogin(); return; }
        activeToken = tk;

        connSeq++;
        pollGen++;
        tokenAgentGen++;
        awaitingAgentSecret = false;
        tokenAgentSecret = "";
        lastAgentState = "";
        lastAgentEpoch = -1;
        agentStatusFails = 0;
        connecting = true;
        urlReady = false;
        opened = false;
        wsConnected = false;
        refreshing = false;
        upSent = false;
        upRetried = false;
        polling = false;
        pollCount = 0;
        synchronized (outBuf) { outBuf.setLength(0); }
        url = null;
        hostId = null;
        ticket = null;
        directUrl = null;
        direct = false;
        WebSocket old = ws;
        ws = null;
        if (old != null) { try { old.close(1000, "reconnect"); } catch (Throwable ignored) {} }

        ensureNotificationPermission();
        startKeepAlive();
        showMainScreen();
        for (int i = 0; i < ST_COUNT; i++) setStep(i, ST_PENDING, "");
        setStep(0, ST_RUNNING, "正在获取团队与主机信息…");
        updateGoButton();
        new Thread(this::connect, "claws-connect").start();
    }

    /** 失败收尾（仅 UI 线程）：当前进行中的那一步标失败，按钮恢复为「连接」。 */
    private void failFlow(String detail) {
        log("[fail] " + detail);
        connecting = false;
        polling = false;
        for (int i = 0; i < ST_COUNT; i++) {
            if (stepState[i] == ST_RUNNING) {
                setStep(i, ST_FAILED, detail);
                break;
            }
        }
        updateGoButton();
    }

    /** 发 `bash ~/up.sh`（只发一次；若之前没轮询过就启动轮询：等 7s，之后每 2s 一次，上限 60 次）。 */
    private synchronized void startUp() {
        if (opened || upSent) return;
        upSent = true; upRetried = false; polling = true; pollCount = 0;
        log("[up] send bash ~/up.sh");
        sendInput("bash ~/up.sh\n");
        schedulePoll(7000);
    }

    /** 收到输出时若还没起 up.sh 且看到 shell 提示符（$ / # 结尾）就立刻发。 */
    private void maybeStartUpOnPrompt(String s) {
        if (opened || upSent) return;
        String t = s.replace("\r", "").replace("\u001b", "");
        if (t.endsWith("$ ") || t.endsWith("# ") || t.endsWith("$") || t.endsWith("#") || t.contains("\n$ ") || t.contains("\n# ")) startUp();
    }

    private void schedulePoll(long delayMs) {
        final int gen = pollGen;
        ui.postDelayed(() -> { if (gen == pollGen) pollOnce(); }, delayMs);
    }

    /** 轮询 /tmp/dsh_token.txt：每 2s 一次，上限 60 次；60 次没出就重发一次 up.sh 再 poll。日志压缩。 */
    private void pollOnce() {
        if (opened || ws == null) return;
        if (!connecting && !polling) return; // 已失败/已取消的流程不再发命令
        if (refreshing && pollCount >= REFRESH_MAX_POLLS) {
            // 重读 /tmp/dsh_token.txt 超时：不打开旧链接，按钮恢复可重试
            polling = false;
            log("[refresh] 读取最新 token URL 超时");
            refreshFailed("读取最新链接超时，请重试");
            return;
        }
        if (pollCount >= 60) {
            if (!upRetried) {
                upRetried = true; pollCount = 0;
                log("[up] token 未出，重发 bash ~/up.sh");
                sendInput("bash ~/up.sh\n");
                schedulePoll(7000);
            } else {
                polling = false;
                log("[poll] 60 次仍无 token，停止");
                failFlow("未获取到 DSH 访问地址，请点击「连接」重试");
            }
            return;
        }
        pollCount++;
        if (pollCount == 1 || pollCount % 10 == 0) log("[poll] #" + pollCount);
        sendInput("cat /tmp/dsh_token.txt\n");
        schedulePoll(2000);
    }

    private void feed(String s) {
        final String found;
        final boolean asRefresh;
        synchronized (outBuf) {
            if (opened) return;
            outBuf.append(s);
            String u = extractDshUrl(outBuf);
            if (u == null) { if (outBuf.length() > 4000) outBuf.delete(0, outBuf.length() - 2000); return; }
            // 刷新时读到什么就打开什么：文件里当前的值即使和旧 URL 相同，也是 DSH 当前有效的链接
            asRefresh = refreshing;
            opened = true;
            found = u;
        }
        final int gen = connSeq;
        if (asRefresh) {
            log("OPEN(fresh) " + found);
            ui.post(() -> { if (gen == connSeq && refreshing) onRefreshUrlReady(found); });
        } else {
            log("OPEN " + found);
            ui.post(() -> { if (gen == connSeq) onDshUrlReady(found); });
        }
    }

    /**
     * URL 到手（第一步、第二步完成，进入第三步）：拿到的是完整带 ?token=... 的最新 URL 后，
     * 立即自动打开浏览器（不再等用户点主界面按钮）；同时把界面切到 Token 分配页，
     * 浏览器返回后看到「打开网页端」，可再手动刷新最新 URL 重新打开。
     */
    private void onDshUrlReady(String found) {
        if (!isCompleteDshUrl(found)) {
            log("忽略不完整 URL（缺少 ?token=...），继续等待");
            return;
        }
        String cleanFound = canonicalDshUrl(found);
        if (!isCompleteDshUrl(cleanFound)) cleanFound = found;
        url = cleanFound;
        urlReady = true;
        connecting = false;
        log("[data] onDshUrlReady raw url: " + describeBytes(found));
        log("[data] onDshUrlReady clean url: " + describeBytes(cleanFound) + " changed=" + !cleanFound.equals(found));
        log("[data] rawUrl原文=" + found);
        log("[data] cleanUrl原文=" + cleanFound);
        setDisplayedUrl(Variant.NOTOKEN ? bareDshUrl(cleanFound) : cleanFound);
        setStep(1, ST_DONE, "DSH 服务已启动");
        String tok = Uri.parse(cleanFound).getQueryParameter("token");
        setStep(2, ST_RUNNING, "已拿到最新链接（token " + (tok == null ? 0 : tok.length()) + " 位），正在打开 DSH…");
        log("[auto] 第 3 步就绪，立即自动打开最新链接（带完整 ?token=...）");
        showTokenScreen();
        updateGoButton();
        // v0.90：先读 /tmp/token_agent.secret 取 3300 前门滚动码，再打开 /__door/enter（不再直接 ACTION_VIEW 裸 DSH URL → 403）。
        startTokenAgentAfterLink();
    }

    // ── 旧 APK 的路：LocalProxy(8099) + 降级 assets + pre-polyfill，在自家 WebView 里加载 ──
    private android.webkit.WebView web;
    private LocalProxy proxy;
    private static final int PROXY_PORT = 8099;

    /** 终端输出里的 URL 候选：从 https:// 到空白/引号/尖括号为止。 */
    private static final java.util.regex.Pattern URL_PATTERN = java.util.regex.Pattern.compile("https://[^\\s\"'<>]+");
    /** ANSI CSI 转义（颜色/光标控制）；防止 URL 尾部被粘上控制序列。 */
    private static final java.util.regex.Pattern ANSI_CSI_PATTERN = java.util.regex.Pattern.compile("\\x1B\\[[0-9;?]*[ -/]*[@-~]");

    /** 清掉终端转义与尾部装饰字符，保留完整 URL（含 ?token=... 查询串）。 */
    private static String cleanUrlCandidate(String raw) {
        if (raw == null) return null;
        String u = ANSI_CSI_PATTERN.matcher(raw).replaceAll("");
        u = u.replaceAll("[\\x00-\\x1F\\x7F]", "");
        while (u.length() > 0 && ").,;]}".indexOf(u.charAt(u.length() - 1)) >= 0) u = u.substring(0, u.length() - 1);
        return u;
    }

    /**
     * 只认「完整 DSH 链接」：https 开头、有主机名、查询串里同时带非空 ?token=<至少10位合法字符>。
     * 被终端换行/截断/转义弄坏、或只有 /? 没 token 的 URL 一律不算，宁可不打开也不打开坏链接。
     */
    private static boolean isCompleteDshUrl(String u) {
        if (u == null || u.isEmpty()) return false;
        try {
            Uri uri = Uri.parse(u);
            if (!"https".equalsIgnoreCase(uri.getScheme())) return false;
            String host = uri.getHost();
            if (host == null || host.isEmpty()) return false;
            // 不要求 token 必须是第一个查询参数（?a=1&token=... 也认）；getQueryParameter 找不到时为 null
            String tok = uri.getQueryParameter("token");
            if (tok == null || tok.length() < 10) return false;
            return tok.matches("[A-Za-z0-9_\\-]+");
        } catch (Throwable t) {
            return false;
        }
    }

    /**
     * 用通过校验的 host + token 重新拼一个干净 URL（只留 https://host/?token=...），
     * 丢掉终端解析可能多带的其它 query / fragment / 尾部杂字符。拼不出时原样返回。
     */
    private static String canonicalDshUrl(String u) {
        try {
            Uri uri = Uri.parse(u);
            String host = uri.getHost();
            String tok = uri.getQueryParameter("token");
            if (host == null || host.isEmpty() || tok == null || tok.isEmpty()) return u;
            int port = uri.getPort();
            return "https://" + host + (port > 0 ? ":" + port : "") + "/?token=" + tok;
        } catch (Throwable t) {
            return u;
        }
    }

    /** notoken 特别版用：去掉 ?token=…，只留 https://host/ 裸地址（host/port 不变；普通版不调用）。 */
    private static String bareDshUrl(String u) {
        try {
            Uri uri = Uri.parse(u);
            String host = uri.getHost();
            if (host == null || host.isEmpty()) return u;
            int port = uri.getPort();
            return "https://" + host + (port > 0 ? ":" + port : "") + "/";
        } catch (Throwable t) {
            return u;
        }
    }

    /** 从终端输出缓冲里取最后一个完整的、带 token 的 DSH URL（输出可能同时含固定入口等无关 URL）。 */
    private static String extractDshUrl(CharSequence text) {
        if (text == null) return null;
        String best = null;
        java.util.regex.Matcher m = URL_PATTERN.matcher(text);
        while (m.find()) {
            String c = cleanUrlCandidate(m.group());
            if (isCompleteDshUrl(c)) best = c;
        }
        return best;
    }

    /**
     * 日志用：把一个字符串的精确字节摊开给人看 —— 字符数 / UTF-8 字节数 / 转义串 / 十六进制。
     * 控制字符（\x1b、\r、\n 等）和非 ASCII 都显示成 \xNN，方便判断 data 是否吃了终端垃圾。
     */
    private static String describeBytes(String s) {
        if (s == null) return "null";
        byte[] b = s.getBytes(StandardCharsets.UTF_8);
        StringBuilder esc = new StringBuilder();
        for (byte x : b) {
            int v = x & 0xFF;
            if (v >= 0x20 && v < 0x7F && v != '"' && v != '\\') esc.append((char) v);
            else esc.append(String.format(Locale.ROOT, "\\x%02X", v));
        }
        StringBuilder hex = new StringBuilder();
        for (byte x : b) hex.append(String.format(Locale.ROOT, "%02x", x & 0xFF));
        return "chars=" + s.length() + " utf8bytes=" + b.length + " escaped=\"" + esc + "\" hex=" + hex;
    }

    /** 日志用：看这个 Intent 会被解析到哪个 Activity（包/类）。 */
    private String describeResolved(Intent i) {
        try {
            ResolveInfo ri = getPackageManager().resolveActivity(i, 0);
            if (ri == null || ri.activityInfo == null) return "null";
            return ri.activityInfo.packageName + "/" + ri.activityInfo.name;
        } catch (Throwable t) {
            return "err:" + t;
        }
    }

    /**
     * 第 3 步就绪后的自动打开（不等用户点按钮）：
     * 记住的浏览器 → 直接 ACTION_VIEW；没记住 → 直接交给系统默认浏览器（或系统自己的选择器）；
     * 系统里连一个能处理 https 的浏览器都没有时，才退回「选浏览器 / 复制链接 / 内置打开」三选一。
     */
    private void autoOpenBrowser(final String url) {
        if (!isCompleteDshUrl(url)) {
            log("打开中止：URL 不完整或缺少 ?token=...（拒绝打开）");
            Toast.makeText(this, "链接不完整（缺少 token），已取消打开", Toast.LENGTH_SHORT).show();
            markOpenFailed();
            return;
        }
        Intent view = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
        String intentData = view.getDataString();
        log("[auto] autoOpenBrowser 开始（已通过完整 URL 校验）");
        log("[data] ACTION_VIEW data: " + describeBytes(intentData));
        log("[data] intentData.equals(lastCopiedUrl)=" + (lastCopiedUrl != null && intentData != null && intentData.equals(lastCopiedUrl))
                + " (lastCopiedUrl=" + (lastCopiedUrl == null ? "null" : "有，见上一条 [data] 剪贴板写入") + ")");
        if (Variant.NOTOKEN) {
            log("[open] NOTOKEN 特别版：打开用裸地址（去掉 ?token=…）= " + describeBytes(bareDshUrl(url)));
        }
        final String target = Variant.NOTOKEN ? bareDshUrl(url) : url;
        setDisplayedUrl(target);
        log("[open] 自动打开：直接 ACTION_VIEW 打开 " + (Variant.NOTOKEN ? "裸地址 https://host/" : "带 token 的完整 URL") + "（不走网关），固定 pkg=" + CHROME_PKG);
        openDirectChromium(target, "自动路径");
    }

    /**
     * 直接 ACTION_VIEW 打开给定 URL（不走网关）。
     * 普通版传带 token 的完整 URL；notoken 版传裸地址 https://host/。
     * 固定 setPackage("org.chromium.chrome")，绝不让系统默认浏览器接手。
     */
    private void openDirectChromium(final String target, final String why) {
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(target));
            i.setPackage(CHROME_PKG);
            log("[open] ACTION_VIEW 直开(" + why + ") pkg=" + CHROME_PKG + " data=" + describeBytes(i.getDataString()));
            log("[auto] resolveActivity(固定 Chromium) → " + describeResolved(i));
            startActivity(i);
            log("[auto] 已用 org.chromium.chrome 直接打开 " + target + "（" + why + "）");
            markOpened("已用 org.chromium.chrome 直接打开 DSH");
            uploadFlowSnapshot("auto-open-direct");
        } catch (Throwable e) {
            log("[open] 直开失败（不退回系统浏览器）: " + e);
            Toast.makeText(MainActivity.this, "org.chromium.chrome 打不开 " + target, Toast.LENGTH_SHORT).show();
            markOpenFailed();
        }
    }

    /** 手动打开（「打开网页端」/主界面按钮）：与自动路径相同，直接 ACTION_VIEW，固定用 org.chromium.chrome。 */
    private void chooseOpen(final String url) {
        if (!isCompleteDshUrl(url)) {
            log("打开中止：URL 不完整或缺少 ?token=...（拒绝打开）");
            Toast.makeText(this, "链接不完整（缺少 token），已取消打开", Toast.LENGTH_SHORT).show();
            markOpenFailed();
            return;
        }
        log("[open] 手动打开：经 3300 前门取码（client=phone）再 ACTION_VIEW，固定 pkg=" + CHROME_PKG);
        performDoorOpen(url, "手动路径");
    }

    private void copyLink(String url) {
        try {
            ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            cm.setPrimaryClip(ClipData.newPlainText("DSH URL", url));
            lastCopiedUrl = url;
            String readBack = null;
            try {
                ClipData rb = cm.getPrimaryClip();
                if (rb != null && rb.getItemCount() > 0 && rb.getItemAt(0).getText() != null) readBack = rb.getItemAt(0).getText().toString();
            } catch (Throwable ignored) {}
            log("[data] ②复制链接 写进剪贴板: " + describeBytes(url));
            log("[data] 剪贴板读回: " + describeBytes(readBack) + " 与写入相等=" + url.equals(readBack));
            log("链接已复制到剪贴板");
        } catch (Throwable e) { log("复制失败: " + e); }
    }

    private void pickBrowser(final String url) {
        try {
            Intent view = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            List<ResolveInfo> ris = getPackageManager().queryIntentActivities(view, 0);
            final List<String> labels = new ArrayList<>(); final List<String> pkgs = new ArrayList<>();
            for (ResolveInfo ri : ris) {
                String l = String.valueOf(ri.loadLabel(getPackageManager())); String p = ri.activityInfo.packageName;
                if (!pkgs.contains(p)) { labels.add(l); pkgs.add(p); }
            }
            // 候选包名：有些 Chromium 快照(org.chromium.chrome) 没注册 VIEW intent-filter，用 launchIntent 探测
            final String[] CAND = {"org.chromium.chrome", "com.android.chrome", "com.microsoft.emmx", "org.mozilla.firefox", "org.chromium.webview_shell"};
            for (String p : CAND) {
                if (pkgs.contains(p)) continue;
                try {
                    Intent li = getPackageManager().getLaunchIntentForPackage(p);
                    if (li == null) continue;
                    String l = String.valueOf(getPackageManager().getApplicationLabel(getPackageManager().getApplicationInfo(p, 0)));
                    labels.add(l); pkgs.add(p);
                } catch (Throwable ignored) {}
            }
            if (labels.isEmpty()) { log("没有可处理 https 的浏览器"); markOpenFailed(); return; }
            new AlertDialog.Builder(this).setTitle("选择浏览器").setItems(labels.toArray(new String[0]), (d, i) -> {
                String pkg = pkgs.get(i);
                String label = labels.get(i);
                Intent v;
                try { v = getPackageManager().getLaunchIntentForPackage(pkg); } catch (Throwable e) { v = null; }
                if (v != null) { v.setAction(Intent.ACTION_VIEW); v.setData(Uri.parse(url)); v.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); }
                else { v = new Intent(Intent.ACTION_VIEW, Uri.parse(url)); v.setPackage(pkg); }
                try {
                    log("[data] pickBrowser ACTION_VIEW data: " + describeBytes(v.getDataString()));
                    startActivity(v);
                    prefs().edit().putString(KEY_BROWSER, pkg).apply();
                    log("打开浏览器: " + pkg + " data=" + (v.getDataString() == null ? "" : v.getDataString()));
                    markOpened("已用 " + label + " 打开 DSH");
                } catch (Throwable e) { log("打开浏览器失败: " + e); markOpenFailed(); }
            }).show();
        } catch (Throwable e) { log("列浏览器失败: " + e); }
    }

    private void openViaProxy(String url) {
        try {
            URL u = new URL(url);
            String up = u.getProtocol() + "://" + u.getHost() + (u.getPort() > 0 ? ":" + u.getPort() : "");
            if (proxy != null) { try { proxy.stop(); } catch (Throwable ignored) {} }
            web = new android.webkit.WebView(this);
            web.getSettings().setJavaScriptEnabled(true);
            web.getSettings().setDomStorageEnabled(true);
            android.webkit.WebView.setWebContentsDebuggingEnabled(true);
            web.setWebViewClient(new android.webkit.WebViewClient());
            android.webkit.CookieManager.getInstance().setAcceptCookie(true);
            android.webkit.CookieManager.getInstance().removeAllCookies(null);
            android.webkit.CookieManager.getInstance().flush();
            proxy = new LocalProxy(up, this, PROXY_PORT);
            proxy.start();
            setContentView(web);
            String pq = u.getPath() == null || u.getPath().isEmpty() ? "/" : u.getPath();
            if (u.getQuery() != null && !u.getQuery().isEmpty()) pq = pq + "?" + u.getQuery();
            String localUrl = "http://127.0.0.1:" + PROXY_PORT + pq;
            log("[data] LocalProxy loadUrl: " + describeBytes(localUrl));
            web.loadUrl(localUrl);
            log("LocalProxy up → " + up + pq.substring(0, Math.min(pq.indexOf('?') < 0 ? pq.length() : pq.indexOf('?'), 60)));
            markOpened("已在内置页面打开 DSH");
        } catch (Throwable t) { log("LocalProxy 失败: " + t); markOpenFailed(); }
    }

    // LocalProxy.AssetSource
    public byte[] read(String name) {
        try { java.io.InputStream in = getAssets().open(name); java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream(); byte[] b = new byte[16384]; int n; while ((n = in.read(b)) > 0) bo.write(b, 0, n); in.close(); return bo.toByteArray(); }
        catch (Exception e) { return null; }
    }
    public String fetchHome(String url) {
        try { return proxy == null ? null : proxy.fetchHome(url); } catch (Exception e) { return null; }
    }
    public String postProcess(String html) {
        try {
            if (html == null) return null;
            html = html.replace("(globalThis.__DSH_BOOT_READY__ ??= Promise.withResolvers())", "(globalThis.__DSH_BOOT_READY__ || (globalThis.__DSH_BOOT_READY__ = Promise.withResolvers()))"); html = java.util.regex.Pattern.compile("globalThis\\.__DSH_BOOT_READY__\\s*\\?\\?=\\s*Promise\\.withResolvers\\(\\)").matcher(html).replaceAll("(globalThis.__DSH_BOOT_READY__ || (globalThis.__DSH_BOOT_READY__ = Promise.withResolvers()))"); android.util.Log.i("ClawsTerm", "fetchHome rewritten, still ??= : " + html.contains("??="));
            byte[] pb = read("dsh/pre-polyfill.js");
            if (pb != null) {
                int at = html.indexOf("<script"); if (at < 0) at = html.indexOf("</head>");
                if (at >= 0) html = html.substring(0, at) + "<script>" + new String(pb, "UTF-8") + "</script>" + html.substring(at);
            }
            return html;
        } catch (Exception e) { return null; }
    }

    private String hostId, url, ticket, directUrl;
    private boolean direct = false;

    private static JSONObject data(JSONObject r) throws Exception {
        if (r.has("error") && !r.isNull("error")) throw new Exception("error: " + r.optJSONObject("error"));
        return r.optJSONObject("data") == null ? r : r.getJSONObject("data");
    }

    private JSONObject rpc(String name, JSONObject p) throws Exception {
        String body = new JSONObject().put("data", p).toString();
        HttpURLConnection c = (HttpURLConnection) new URL(API + "/api/" + name).openConnection();
        c.setRequestMethod("POST"); c.setConnectTimeout(15000); c.setReadTimeout(30000); c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/json");
        String tk = activeToken == null ? "" : activeToken.trim();
        if (!tk.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + tk);
        if (hostId != null && !hostId.isEmpty()) c.setRequestProperty("x-team-id", hostId);
        try (OutputStream o = c.getOutputStream()) { o.write(body.getBytes(StandardCharsets.UTF_8)); }
        StringBuilder sb = new StringBuilder(); int code = c.getResponseCode();
        try (BufferedReader rd = new BufferedReader(new InputStreamReader(code >= 400 ? c.getErrorStream() : c.getInputStream(), StandardCharsets.UTF_8))) {
            String l; while ((l = rd.readLine()) != null) sb.append(l);
        }
        String nt = c.getHeaderField("set-auth-token");
        if (nt != null && !nt.isEmpty()) {
            activeToken = nt;
            prefs().edit().putString(KEY_TOKEN, nt).apply();
            ui.post(() -> { if (tokenBox != null) tokenBox.setText(nt); });
        }
        return new JSONObject(sb.toString());
    }

    private static String teamId(JSONObject d) throws Exception {
        JSONArray a = d.optJSONArray("teams"); if (a == null) a = d.optJSONArray("items");
        JSONObject t = a.getJSONObject(0); return t.optString("id", t.optString("teamId", ""));
    }

    /** 原有连接链（后台线程）。步骤：0 拉起云主机 → 1 拉起 DSH → 2 打开 DSH 连接。 */
    private void connect() {
        final int mySeq = connSeq;
        try {
            String tk = activeToken == null ? "" : activeToken.trim();
            if (tk.isEmpty()) {
                ui.post(() -> { if (mySeq == connSeq) { connecting = false; startLoginWebView(); } });
                return;
            }
            String teamId = teamId(data(rpc("getTeams", new JSONObject())));
            if (mySeq != connSeq) return;
            hostId = teamId;
            JSONObject hd = data(rpc("getHosts", new JSONObject().put("teamId", teamId)));
            if (mySeq != connSeq) return;
            JSONArray hosts = hd.optJSONArray("hosts"); if (hosts == null && hd.optJSONArray("items") != null) hosts = hd.optJSONArray("items");
            if (hosts == null && hd.has("id")) { hostId = hd.optString("id"); }
            else if (hosts != null && hosts.length() > 0) {
                JSONObject first = hosts.getJSONObject(0); hostId = first.optString("id", first.optString("hostId", ""));
                boolean picked = false;
                for (int i = 0; i < hosts.length(); i++) { JSONObject h = hosts.getJSONObject(i); if (h.optBoolean("online") && "cloud".equals(h.optString("kind"))) { hostId = h.optString("id", hostId); picked = true; break; } }
                if (!picked) for (int i = 0; i < hosts.length(); i++) { JSONObject h = hosts.getJSONObject(i); if (h.optBoolean("online")) { hostId = h.optString("id", hostId); break; } }
            }
            log("teamId=" + teamId + " hostId=" + hostId);
            // 冷启动唤醒：先 openHostView{hostId} 把停机/注销的 VM 叫起来，再取 terminal ticket
            try { JSONObject hv = data(rpc("openHostView", new JSONObject().put("hostId", hostId))); log("openHostView ok (url/password 已取)"); } catch (Throwable he) { log("openHostView 失败（继续取票）: " + he); }
            if (mySeq != connSeq) return;
            JSONObject td = data(rpc("createTerminalTicket", new JSONObject().put("hostId", hostId).put("direct", false)));
            if (mySeq != connSeq) return;
            ticket = td.optString("ticket", "");
            JSONObject d = td.optJSONObject("direct");
            if (d != null && d.optString("ticket", "").length() > 0) directUrl = "ws://127.0.0.1:" + d.optInt("port") + "/terminal/ws?ticket=" + d.optString("ticket") + "&cols=80&rows=24"; else directUrl = "ws://127.0.0.1:" + td.optInt("port") + "/terminal/ws?ticket=" + ticket + "&cols=80&rows=24";
            url = "wss://api.clawsgo.cn/terminal/ws?ticket=" + ticket + "&cols=80&rows=24";
            log("ticket 到手 len=" + ticket.length());
            // 第一步完成、第二步开始（只在界面线程改步骤）
            ui.post(() -> {
                if (mySeq != connSeq) return;
                setStep(0, ST_DONE, "云主机已就绪");
                setStep(1, ST_RUNNING, "正在连接终端并拉起 DSH…");
            });
            Request req = new Request.Builder().url(direct ? directUrl : url).build();
            ws = http.newWebSocket(req, new WebSocketListener() {
                @Override public void onOpen(final WebSocket w, Response r) {
                    if (mySeq != connSeq) return;
                    wsConnected = true;
                    log("ws connected"); sendInput("\n");
                    ui.post(() -> { if (mySeq == connSeq) setStepDetail(1, "终端已连接，正在拉起 DSH…"); });
                    // ① 先 '\n'；看到提示符（在 onMessage 里判）或至少 1s 后再起 up.sh
                    ui.postDelayed(() -> { if (mySeq == connSeq) startUp(); }, 1000);
                }
                @Override public void onMessage(WebSocket w, String text) {
                    if (mySeq != connSeq) return;
                    try { JSONObject j = new JSONObject(text); String t = j.optString("t");
                        if ("data".equals(t)) {
                            byte[] raw = Base64.decode(j.optString("d"), Base64.DEFAULT);
                            String s = new String(raw, StandardCharsets.UTF_8);
                            boolean secretOut = captureAgentSecret(s);
                            if (!secretOut && !(s.contains("No such file") || s.trim().equals("cat /tmp/dsh_token.txt"))) log(s);
                            maybeStartUpOnPrompt(s); feed(s);
                        } else if ("exit".equals(t) || "detached".equals(t)) log("[ws " + t + "]");
                    } catch (Throwable ignored) {}
                }
                @Override public void onFailure(WebSocket w, Throwable t, Response r) {
                    if (mySeq != connSeq) return;
                    wsConnected = false;
                    log("ws fail: " + t.getMessage());
                    ui.post(() -> {
                        if (mySeq != connSeq) return;
                        if (opened) { updateGoButton(); return; } // 已有 URL 后终端断了：主界面按钮恢复「连接」可重连
                        if (refreshing) refreshFailed("终端连接已断开，请返回主界面重新连接");
                        else failFlow("终端连接失败，请点击「连接」重试");
                    });
                }
                @Override public void onClosed(WebSocket w, int code, String reason) {
                    if (mySeq != connSeq) return;
                    wsConnected = false;
                    log("ws closed " + code);
                    ui.post(() -> {
                        if (mySeq != connSeq) return;
                        if (opened) { updateGoButton(); return; }
                        if (refreshing) refreshFailed("终端连接已断开，请返回主界面重新连接");
                        else failFlow("终端连接已关闭，请点击「连接」重试");
                    });
                }
            });
        } catch (Throwable t) {
            log("connect 失败: " + t);
            ui.post(() -> { if (mySeq == connSeq) failFlow("连接失败，请检查 Token 与网络后重试"); });
        }
    }

    // ①-a 自动取 token：内嵌 WebView 打开 ClawsGO 登录页，每 1s 读 localStorage.clawsgo_token；拿到就存库并继续 connect（手输框仍在）
    private android.webkit.WebView loginWeb = null;
    private void startLoginWebView() {
        try {
            android.webkit.WebView.setWebContentsDebuggingEnabled(true);
            // 每次点「登录」都从新鲜登录页开始：清掉 WebView 旧的 clawsgo_token，才能看到手机号→验证码流程。
            try { android.webkit.WebStorage.getInstance().deleteAllData(); } catch (Throwable ignored) {}
            try { android.webkit.CookieManager.getInstance().removeAllCookies(null); } catch (Throwable ignored) {}
            loginWeb = new android.webkit.WebView(this);
            android.webkit.WebSettings ws = loginWeb.getSettings();
            ws.setJavaScriptEnabled(true); ws.setDomStorageEnabled(true); ws.setDatabaseEnabled(true);
            loginWeb.setWebViewClient(new android.webkit.WebViewClient());
            setContentView(loginWeb);
            log("[login] 打开内嵌 WebView 登录页 https://app.clawsgo.cn/login");
            loginWeb.loadUrl("https://app.clawsgo.cn/login");
            ui.postDelayed(this::pollLoginToken, 1000);
        } catch (Throwable e) { log("登录页失败: " + e); loginWeb = null; showMainScreen(); }
    }
    private void pollLoginToken() {
        if (loginWeb == null) return;
        loginWeb.evaluateJavascript("(function(){try{return localStorage.getItem('clawsgo_token')||''}catch(e){return ''}})()", value -> {
            if (loginWeb == null) return; // 登录页已被返回取消
            String v = "";
            try { if (value != null && !value.equals("null")) v = new JSONArray("[" + value + "]").optString(0, ""); } catch (Throwable ignored) {}
            v = v == null ? "" : v.trim();
            if (!v.isEmpty()) {
                prefs().edit().putString(KEY_TOKEN, v).apply();
                if (tokenBox != null) tokenBox.setText(v);
                log("[login] 拿到 clawsgo_token，继续 connect");
                loginWeb = null;
                beginConnect();
            } else { ui.postDelayed(this::pollLoginToken, 1000); }
        });
    }

    private void sendInput(String s) {
        WebSocket w = ws;
        if (w == null) return;
        String b64 = Base64.encodeToString(s.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
        try { w.send("{\"t\":\"input\",\"d\":\"" + b64 + "\"}"); } catch (Throwable ignored) {}
    }
}
