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
    /** 直开那条路保留给新版 WebView 手机（如红米K20）：改 true 即走 ACTION_VIEW；默认 false 走 LocalProxy 降级。 */
    private static final boolean USE_DIRECT = false;

    private static final String PREFS = "clawsgo";
    private static final String KEY_TOKEN = "clawsgo_token";
    private static final String KEY_BROWSER = "browser_pkg";

    // ── 配色 ──
    private static final int C_BG = 0xFF0F1114;
    private static final int C_CARD = 0xFF161B22;
    private static final int C_CARD_STROKE = 0xFF252C36;
    private static final int C_FIELD = 0xFF0B0E12;
    private static final int C_TEXT = 0xFFE6EAF0;
    private static final int C_MUTED = 0xFF8B949E;
    private static final int C_DIM = 0xFF5C6673;
    private static final int C_ACCENT = 0xFF3B82F6;
    private static final int C_PRIMARY = 0xFF2563EB;
    private static final int C_GREEN = 0xFF22C55E;
    private static final int C_RED = 0xFFEF4444;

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
    private LinearLayout mainRoot, tokenRoot, tokenList;
    private TextView go, tokenCount;
    private ScrollView logScroll;
    private TextView logToggle;
    private boolean logExpanded = false;
    private boolean onTokenScreen = false;
    private static final class TokenRowView { String id; long issuedAt; TextView countdown; }
    private final List<TokenRowView> tokenRows = new ArrayList<>();
    private boolean receiverOn = false;

    private EditText tokenBox;
    private TextView out;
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

    /** 点「打开网页端」→ 先重跑 up.sh 拿新 URL 再打开；刷新期间不复用旧 URL。 */
    private volatile boolean refreshing = false;
    /** 刷新时要淘汰的旧 URL（轮询先读到的旧文件内容不算刷新成功）。 */
    private volatile String staleUrl = null;
    private static final int REFRESH_MAX_POLLS = 15; // 约 7s + 14×2s ≈ 35s 超时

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
            getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        } catch (Throwable ignored) {}

        mainRoot = buildMainScreen();
        tokenRoot = buildTokenScreen();
        tokenRoot.setVisibility(View.GONE);

        appRoot = new FrameLayout(this);
        appRoot.setBackgroundColor(C_BG);
        appRoot.addView(mainRoot, new FrameLayout.LayoutParams(MATCH, MATCH));
        appRoot.addView(tokenRoot, new FrameLayout.LayoutParams(MATCH, MATCH));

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
    }

    private static final int MATCH = ViewGroup.LayoutParams.MATCH_PARENT;
    private static final int WRAP = ViewGroup.LayoutParams.WRAP_CONTENT;

    /** 主界面：顶部 Token 输入框 + 中间三步卡片 + 运行日志（可折叠）+ 底部共用按钮（悬浮在 appRoot）。 */
    private LinearLayout buildMainScreen() {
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
        field.setBackground(round(C_FIELD, 0xFF2A323D, 12f));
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
        out.setTextColor(0xFF9AA4B2);
        out.setTypeface(Typeface.MONOSPACE);
        out.setPadding(dp(12), dp(10), dp(12), dp(10));
        out.setTextIsSelectable(true);
        out.setLineSpacing(0f, 1.15f);
        logScroll.addView(out, new ScrollView.LayoutParams(MATCH, WRAP));

        // 占位把内容顶到上方，底部按钮悬浮在 appRoot 上
        View spacer = new View(this);
        root.addView(spacer, new LinearLayout.LayoutParams(MATCH, 0, 1f));
        return root;
    }

    /** Token 分配显示界面：上面列表（现在可空），下面由共用底部按钮「打开网页端」承载。 */
    private LinearLayout buildTokenScreen() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(C_BG);
        int padH = dp(20);
        root.setPadding(padH, dp(16), padH, dp(100));

        TextView back = text("‹ 返回连接", 14, C_ACCENT, Typeface.NORMAL);
        back.setPadding(0, dp(6), dp(12), dp(6));
        back.setOnClickListener(v -> showMainScreen());
        root.addView(back, new LinearLayout.LayoutParams(WRAP, WRAP));

        TextView title = text("Token 分配", 28, C_TEXT, Typeface.BOLD);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(MATCH, WRAP);
        tlp.topMargin = dp(10);
        root.addView(title, tlp);

        TextView caption = text("已分配的 Token 到期、超额或新 Token 握手完成后自动清除，下方保留记录与原因。", 12, C_MUTED, Typeface.NORMAL);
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
                color = 0xFF93C5FD;
                badgeFill = Color.argb(0x33, 0x3B, 0x82, 0xF6);
                badgeStroke = C_ACCENT;
                chipFill = Color.argb(0x26, 0x3B, 0x82, 0xF6);
                chipStroke = Color.argb(0x66, 0x3B, 0x82, 0xF6);
                titleColor = C_TEXT;
                detailColor = 0xFFB8C4D6;
                break;
            case ST_DONE:
                color = 0xFF4ADE80;
                badgeFill = Color.argb(0x33, 0x22, 0xC5, 0x5E);
                badgeStroke = C_GREEN;
                chipFill = Color.argb(0x26, 0x22, 0xC5, 0x5E);
                chipStroke = Color.argb(0x66, 0x22, 0xC5, 0x5E);
                titleColor = C_TEXT;
                detailColor = C_MUTED;
                break;
            case ST_FAILED:
                color = 0xFFF87171;
                badgeFill = Color.argb(0x33, 0xEF, 0x44, 0x44);
                badgeStroke = C_RED;
                chipFill = Color.argb(0x26, 0xEF, 0x44, 0x44);
                chipStroke = Color.argb(0x66, 0xEF, 0x44, 0x44);
                titleColor = C_TEXT;
                detailColor = 0xFFF3B4B4;
                break;
            default:
                color = C_MUTED;
                badgeFill = 0xFF1E242C;
                badgeStroke = 0xFF3A424E;
                chipFill = Color.TRANSPARENT;
                chipStroke = C_CARD_STROKE;
                titleColor = 0xFFB3BAC5;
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
        if (refreshing) {
            go.setText("刷新链接中…");
            go.setEnabled(false);
            go.setAlpha(0.55f);
            return;
        }
        if (onTokenScreen) {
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

    /** 仅 UI 线程调用。恢复显示主界面（登录 WebView / 内置 WebView 之后也能切回来）。 */
    private void showMainScreen() {
        onTokenScreen = false;
        if (mainRoot != null) mainRoot.setVisibility(View.VISIBLE);
        if (tokenRoot != null) tokenRoot.setVisibility(View.GONE);
        if (appRoot != null && appRoot.getParent() == null) setContentView(appRoot);
        ui.removeCallbacks(countdownTicker);
        updateGoButton();
    }

    /** 仅 UI 线程调用：整个界面切到 Token 分配显示界面。 */
    private void showTokenScreen() {
        onTokenScreen = true;
        if (mainRoot != null) mainRoot.setVisibility(View.GONE);
        if (tokenRoot != null) tokenRoot.setVisibility(View.VISIBLE);
        if (appRoot != null && appRoot.getParent() == null) setContentView(appRoot);
        startKeepAlive();
        renderTokens();
        updateGoButton();
        ui.removeCallbacks(countdownTicker);
        ui.postDelayed(countdownTicker, 1000);
    }

    private void onPrimaryClicked() {
        if (onTokenScreen) {
            // Token 分配界面底部按钮「打开网页端」：走原有选择打开方式（记住的浏览器 / 弹窗三选一）。
            openWeb();
            return;
        }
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
     * 点「打开网页端」的真实路径（仅 UI 线程）：
     * 不拿旧 URL 直接开；利用还开着的 ws 重跑 `bash ~/up.sh` 让 DSH 重新生成 token，
     * 同时轮询 /tmp/dsh_token.txt；只有拿到与旧 URL 不同的新 URL 才放行打开（见 feed/onRefreshUrlReady）。
     */
    private void startRefreshAndOpen(final String old) {
        if (refreshing) return;
        refreshing = true;
        staleUrl = old;
        opened = false;   // 重新允许 feed 解析接下来的终端输出
        upSent = true;    // 阻止 maybeStartUpOnPrompt/旧 startUp 再发第二次 up.sh
        upRetried = false;
        polling = true;
        pollCount = 0;
        synchronized (outBuf) { outBuf.setLength(0); }
        pollGen++;        // 旧的轮询定时器全部作废
        log("[refresh] 重新执行 bash ~/up.sh 获取最新 token URL");
        updateGoButton();
        sendInput("bash ~/up.sh\n");
        schedulePoll(7000);
    }

    /** 刷新成功（仅 UI 线程）：换成本次新拿到的 URL，再走原有 chooseOpen。 */
    private void onRefreshUrlReady(final String fresh) {
        if (!refreshing) return; // 已被返回键取消
        url = fresh;
        urlReady = true;
        refreshing = false;
        staleUrl = null;
        opened = true;
        polling = false;
        connecting = false;
        log("[refresh] 已拿到最新链接，直接打开");
        if (stepState[2] != ST_DONE) setStep(2, ST_RUNNING, "已获取最新链接，正在打开 DSH…");
        updateGoButton();
        chooseOpen(fresh);
    }

    /** 刷新失败/超时（仅 UI 线程）：不打开旧 URL，按钮恢复可重试。 */
    private void refreshFailed(String msg) {
        refreshing = false;
        polling = false;
        opened = true;    // 丢弃迟到的输出，避免误用
        staleUrl = null;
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
        staleUrl = null;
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
            TextView t1 = text("暂无已分配的 Token", 15, 0xFFC7CED8, Typeface.BOLD);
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
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(round(C_CARD, active ? 0xFF2C3541 : C_CARD_STROKE, 16f));
        card.setPadding(dp(16), dp(14), dp(16), dp(14));
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(MATCH, WRAP);
        clp.bottomMargin = dp(10);
        card.setLayoutParams(clp);

        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        card.addView(top, new LinearLayout.LayoutParams(MATCH, WRAP));

        // 「已分配Token SK-…****」：尾部一律星号隐藏
        TextView main = text("已分配Token " + r.masked, 15, active ? C_TEXT : 0xFF7B8491, Typeface.BOLD);
        if (!active) main.setPaintFlags(main.getPaintFlags() | Paint.STRIKE_THRU_TEXT_FLAG);
        top.addView(main, lp(0, WRAP, 1f));

        if (active) {
            TextView pill = text("有效", 11, C_GREEN, Typeface.BOLD);
            pill.setPadding(dp(8), dp(3), dp(8), dp(3));
            pill.setBackground(round(Color.argb(0x22, 0x22, 0xC5, 0x5E), Color.argb(0x55, 0x22, 0xC5, 0x5E), 20f));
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
            rv.countdown = countdown;
            tokenRows.add(rv);
            countdown.setText("有效期剩余 " + formatRemain(TokenKeeper.remainingMs(r, now)));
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

            TextView reason = text("原因：" + (r.reason == null ? "" : r.reason), 12, 0xFFF3B4B4, Typeface.NORMAL);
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
            long left = rv.issuedAt + TokenKeeper.TTL_MS - now;
            if (left < 0L) left = 0L;
            rv.countdown.setText("有效期剩余 " + formatRemain(left));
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
        if (onTokenScreen) {
            cancelRefreshIfAny();
            showMainScreen();
            return;
        }
        if (loginWeb != null) {
            android.webkit.WebView w = loginWeb;
            loginWeb = null;
            try { w.destroy(); } catch (Throwable ignored) {}
            showMainScreen();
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
        if (tk.isEmpty()) { startLoginWebView(); return; }
        activeToken = tk;

        connSeq++;
        pollGen++;
        connecting = true;
        urlReady = false;
        opened = false;
        wsConnected = false;
        refreshing = false;
        staleUrl = null;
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
            // 刷新只重跑一次 up.sh：超时就不开旧链接，按钮恢复可重试
            polling = false;
            log("[refresh] 等待新 token 超时");
            refreshFailed("刷新链接超时，请重试");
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
            java.util.regex.Matcher m = java.util.regex.Pattern.compile("https://[^\\s\"'<>]+").matcher(outBuf);
            String u = null;
            while (m.find()) { String c = m.group(); if (c.contains("/?token=") || c.contains("token=")) u = c; }
            if (u == null) { if (outBuf.length() > 4000) outBuf.delete(0, outBuf.length() - 2000); return; }
            if (refreshing) {
                // 刷新时若读到的还是旧 URL（up.sh 尚未重写 /tmp/dsh_token.txt），不算新链接，继续等
                if (u.equals(staleUrl)) {
                    if (outBuf.length() > 4000) outBuf.delete(0, outBuf.length() - 2000);
                    return;
                }
                asRefresh = true;
            } else {
                asRefresh = false;
            }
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

    /** URL 到手：第二步完成、第三步进行中；按钮文字变「打开Chrome浏览器」。不自动弹选择框。 */
    private void onDshUrlReady(String found) {
        url = found;
        urlReady = true;
        connecting = false;
        setStep(1, ST_DONE, "DSH 服务已启动");
        setStep(2, ST_RUNNING, "DSH 已就绪，点「打开Chrome浏览器」继续");
        updateGoButton();
    }

    // ── 旧 APK 的路：LocalProxy(8099) + 降级 assets + pre-polyfill，在自家 WebView 里加载 ──
    private android.webkit.WebView web;
    private LocalProxy proxy;
    private static final int PROXY_PORT = 8099;

    /** 拿到 DSH URL 后三选一：选浏览器 / 复制链接 / 内置打开（LocalProxy）。记住上次浏览器（browser_pkg）直开。 */
    private void chooseOpen(final String url) {
        // ② 记住上次浏览器选择：有记录就 setPackage 直开；无记录/失效则弹列表
        String lastPkg = prefs().getString(KEY_BROWSER, "");
        if (lastPkg != null && !lastPkg.isEmpty()) {
            try {
                Intent lv = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                lv.setPackage(lastPkg);
                startActivity(lv);
                log("用上次浏览器直开: " + lastPkg);
                markOpened("已用上次选择的浏览器打开 DSH");
                return;
            } catch (Throwable e) {
                prefs().edit().remove(KEY_BROWSER).apply();
                log("上次浏览器不可用，重新选择");
            }
        }
        final String[] items = {"① 选浏览器打开", "② 复制链接", "③ 内置打开（LocalProxy）"};
        new AlertDialog.Builder(this).setTitle("选择打开方式").setItems(items, (d, which) -> {
            if (which == 0) pickBrowser(url);
            else if (which == 1) copyLink(url);
            else { try { openViaProxy(url); } catch (Throwable e) { log("内置打开失败: " + e); markOpenFailed(); } }
        }).show();
    }

    private void copyLink(String url) {
        try {
            ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            cm.setPrimaryClip(ClipData.newPlainText("DSH URL", url));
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
                    startActivity(v);
                    prefs().edit().putString(KEY_BROWSER, pkg).apply();
                    log("打开浏览器: " + pkg);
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
            web.loadUrl("http://127.0.0.1:" + PROXY_PORT + pq);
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
                            String s = new String(raw, StandardCharsets.UTF_8); if (!(s.contains("No such file") || s.trim().equals("cat /tmp/dsh_token.txt"))) log(s); maybeStartUpOnPrompt(s); feed(s);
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
            loginWeb = new android.webkit.WebView(this);
            android.webkit.WebSettings ws = loginWeb.getSettings();
            ws.setJavaScriptEnabled(true); ws.setDomStorageEnabled(true); ws.setDatabaseEnabled(true);
            loginWeb.setWebViewClient(new android.webkit.WebViewClient());
            setContentView(loginWeb);
            log("[login] 打开 https://app.clawsgo.cn 登录页");
            loginWeb.loadUrl("https://app.clawsgo.cn");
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
