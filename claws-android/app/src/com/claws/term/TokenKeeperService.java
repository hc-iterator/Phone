package com.claws.term;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.graphics.Color;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

/**
 * 前台保活服务（常驻通知）：提高进程优先级，让 Activity 退到后台后
 * WebSocket 终端与 Token 生命周期巡检仍能继续。
 * 每秒 tick 一次 TokenKeeper：到 10 分钟 / 金额 > ¥1.1 立即标删除。
 */
public class TokenKeeperService extends Service {
    public static final String CHANNEL_ID = "clouddsh_keepalive";
    public static final int NOTIFICATION_ID = 0x0C1A;
    private static final long TICK_MS = 1000L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable ticker = new Runnable() {
        @Override public void run() {
            try {
                TokenKeeper.get(getApplicationContext()).tick();
            } catch (Throwable ignored) {
            }
            handler.postDelayed(this, TICK_MS);
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        createChannel();
        startForeground(NOTIFICATION_ID, buildNotification());
        try {
            TokenKeeper.get(getApplicationContext()).tick();
        } catch (Throwable ignored) {
        }
        handler.postDelayed(ticker, TICK_MS);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override public void onDestroy() {
        handler.removeCallbacks(ticker);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) {
        return null;
    }

    private void createChannel() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "CloudDSH 后台保活", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("保持云主机连接与 Token 生命周期巡检");
        ch.setShowBadge(false);
        ch.enableLights(false);
        ch.enableVibration(false);
        ch.setSound(null, null);
        nm.createNotificationChannel(ch);
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (android.os.Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, flags);
        Notification.Builder b = new Notification.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("CloudDSH 保持后台运行")
                .setContentText("正在维持云主机连接 · 看护已分配 Token")
                .setContentIntent(pi)
                .setOngoing(true)
                .setShowWhen(false)
                .setCategory(Notification.CATEGORY_SERVICE)
                .setColor(Color.parseColor("#2563EB"));
        return b.build();
    }
}
