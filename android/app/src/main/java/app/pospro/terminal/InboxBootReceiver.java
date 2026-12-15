package app.pospro.terminal;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Nyalakan lagi penerima notifikasi setelah HP restart atau APK diperbarui. */
public class InboxBootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
            || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
            || "android.intent.action.QUICKBOOT_POWERON".equals(action)) {
            InboxService.start(context);
        }
    }
}
