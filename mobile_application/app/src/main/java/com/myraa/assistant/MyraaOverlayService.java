package com.myraa.assistant;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.graphics.PixelFormat;
import android.os.Build;
import android.os.IBinder;
import android.view.Gravity;
import android.view.LayoutInflater;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.core.app.NotificationCompat;

public class MyraaOverlayService extends Service {

    private WindowManager windowManager;
    private View overlayView;
    private View bubbleOrb;
    private LinearLayout skydivePanel;
    private TextView hudStatusText;
    private WindowManager.LayoutParams params;
    private DeviceManager deviceManager;

    private static final String CHANNEL_ID = "myraa_floating_assistant";
    private static final int NOTIFICATION_ID = 1001;

    public static boolean isRunning = false;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        isRunning = true;
        deviceManager = new DeviceManager(this);
        createNotificationChannel();
        startForeground(NOTIFICATION_ID, buildForegroundNotification());

        windowManager = (WindowManager) getSystemService(WINDOW_SERVICE);
        LayoutInflater inflater = (LayoutInflater) getSystemService(LAYOUT_INFLATER_SERVICE);
        overlayView = inflater.inflate(R.layout.overlay_bubble, null);

        bubbleOrb = overlayView.findViewById(R.id.bubbleOrb);
        skydivePanel = overlayView.findViewById(R.id.skydivePanel);
        hudStatusText = overlayView.findViewById(R.id.hudStatusText);

        int layoutType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                : WindowManager.LayoutParams.TYPE_PHONE;

        params = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                layoutType,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                PixelFormat.TRANSLUCENT
        );

        params.gravity = Gravity.TOP | Gravity.START;
        params.x = 30;
        params.y = 220;

        setupHudActions();

        // Floating Bubble Dragging and Tap-to-Expand Skydive HUD
        bubbleOrb.setOnTouchListener(new View.OnTouchListener() {
            private int initialX;
            private int initialY;
            private float initialTouchX;
            private float initialTouchY;
            private long touchStartTime;

            @Override
            public boolean onTouch(View v, MotionEvent event) {
                switch (event.getAction()) {
                    case MotionEvent.ACTION_DOWN:
                        initialX = params.x;
                        initialY = params.y;
                        initialTouchX = event.getRawX();
                        initialTouchY = event.getRawY();
                        touchStartTime = System.currentTimeMillis();
                        return true;

                    case MotionEvent.ACTION_MOVE:
                        params.x = initialX + (int) (event.getRawX() - initialTouchX);
                        params.y = initialY + (int) (event.getRawY() - initialTouchY);
                        windowManager.updateViewLayout(overlayView, params);
                        return true;

                    case MotionEvent.ACTION_UP:
                        long duration = System.currentTimeMillis() - touchStartTime;
                        float diffX = Math.abs(event.getRawX() - initialTouchX);
                        float diffY = Math.abs(event.getRawY() - initialTouchY);
                        if (duration < 320 && diffX < 18 && diffY < 18) {
                            toggleSkydivePanel(true);
                        }
                        return true;
                }
                return false;
            }
        });

        try {
            windowManager.addView(overlayView, params);
        } catch (Exception e) {
            e.printStackTrace();
        }
    }

    private void toggleSkydivePanel(boolean expand) {
        if (bubbleOrb == null || skydivePanel == null) return;
        bubbleOrb.setVisibility(expand ? View.GONE : View.VISIBLE);
        skydivePanel.setVisibility(expand ? View.VISIBLE : View.GONE);
        if (expand && hudStatusText != null) {
            boolean accessOn = MyraaAccessibilityService.isServiceRunning();
            hudStatusText.setText(accessOn
                    ? "⚡ Super Touch Ready — Choose action:"
                    : "⚠️ Enable Accessibility for Touch Actions");
        }
    }

    private void setupHudActions() {
        TextView btnClose = overlayView.findViewById(R.id.btnCloseHud);
        Button btnVoice = overlayView.findViewById(R.id.btnHudVoice);
        Button btnRead = overlayView.findViewById(R.id.btnHudRead);
        Button btnUp = overlayView.findViewById(R.id.btnHudScrollUp);
        Button btnDown = overlayView.findViewById(R.id.btnHudScrollDown);
        Button btnBack = overlayView.findViewById(R.id.btnHudBack);
        Button btnHome = overlayView.findViewById(R.id.btnHudHome);
        Button btnShot = overlayView.findViewById(R.id.btnHudShot);

        if (btnClose != null) {
            btnClose.setOnClickListener(v -> toggleSkydivePanel(false));
        }

        if (btnVoice != null) {
            btnVoice.setOnClickListener(v -> {
                toggleSkydivePanel(false);
                Intent launchIntent = new Intent(MyraaOverlayService.this, MainActivity.class);
                launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                launchIntent.putExtra("myraa_auto_listen", true);
                startActivity(launchIntent);
            });
        }

        if (btnRead != null) {
            btnRead.setOnClickListener(v -> {
                MyraaAccessibilityService acc = MyraaAccessibilityService.getInstance();
                if (acc != null) {
                    String txt = acc.dumpScreenText();
                    String preview = txt.length() > 140 ? txt.substring(0, 140) : txt;
                    if (hudStatusText != null) hudStatusText.setText("👁️ " + preview.replace("\n", " "));
                    deviceManager.speak("Screen par dikh raha hai: " + preview);
                } else if (hudStatusText != null) {
                    hudStatusText.setText("⚠️ Pehle Accessibility ON karein");
                }
            });
        }

        if (btnUp != null) {
            btnUp.setOnClickListener(v -> {
                MyraaAccessibilityService acc = MyraaAccessibilityService.getInstance();
                if (acc != null) acc.scrollDirection("up");
            });
        }

        if (btnDown != null) {
            btnDown.setOnClickListener(v -> {
                MyraaAccessibilityService acc = MyraaAccessibilityService.getInstance();
                if (acc != null) acc.scrollDirection("down");
            });
        }

        if (btnBack != null) {
            btnBack.setOnClickListener(v -> {
                MyraaAccessibilityService acc = MyraaAccessibilityService.getInstance();
                if (acc != null) acc.performBack();
            });
        }

        if (btnHome != null) {
            btnHome.setOnClickListener(v -> {
                MyraaAccessibilityService acc = MyraaAccessibilityService.getInstance();
                if (acc != null) acc.performHome();
            });
        }

        if (btnShot != null) {
            btnShot.setOnClickListener(v -> {
                toggleSkydivePanel(false);
                MyraaAccessibilityService acc = MyraaAccessibilityService.getInstance();
                if (acc != null) {
                    overlayView.postDelayed(acc::performScreenshot, 250);
                }
            });
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "MYRAA Skydive Floating Assistant",
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Shows active Skydive HUD & mobile touch control status.");
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }
    }

    private Notification buildForegroundNotification() {
        Intent notificationIntent = new Intent(this, MainActivity.class);
        PendingIntent pendingIntent = PendingIntent.getActivity(
                this, 0, notificationIntent,
                PendingIntent.FLAG_IMMUTABLE
        );

        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setContentTitle("MYRAA Skydive HUD Active")
                .setContentText("Tap floating orb anytime for voice & screen control.")
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentIntent(pendingIntent)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build();
    }

    @Override
    public void onDestroy() {
        super.onDestroy();
        isRunning = false;
        if (overlayView != null && windowManager != null) {
            try {
                windowManager.removeView(overlayView);
            } catch (Exception ignored) {}
        }
    }
}
