package com.eleazar.afull;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;

@CapacitorPlugin(name = "AppInstaller")
public class AppInstallerPlugin extends Plugin {

    @PluginMethod
    public void install(PluginCall call) {
        String uriStr = call.getString("uri");
        if (uriStr == null) {
            call.reject("Falta uri");
            return;
        }

        try {
            Uri parsed = Uri.parse(uriStr);
            if ("content".equals(parsed.getScheme())) {
                launchInstallerUri(parsed, call);
                return;
            }
            String path = parsed.getPath();
            if (path == null) {
                call.reject("URI invalida");
                return;
            }
            File file = new File(path);
            if (!file.exists()) {
                call.reject("APK no encontrado");
                return;
            }
            launchInstallerFile(file, call);
        } catch (Exception e) {
            call.reject("Error al abrir instalador: " + e.getMessage());
        }
    }

    @PluginMethod
    public void installBase64(PluginCall call) {
        String data = call.getString("data");
        String filename = call.getString("filename");
        if (data == null) {
            call.reject("Falta data");
            return;
        }
        if (filename == null) filename = "afull-update.apk";

        try {
            File file = new File(getContext().getCacheDir(), filename);
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            FileOutputStream out = new FileOutputStream(file);
            out.write(bytes);
            out.close();
            launchInstallerFile(file, call);
        } catch (Exception e) {
            call.reject("Error al guardar APK: " + e.getMessage());
        }
    }

    private void launchInstallerFile(File file, PluginCall call) {
        Uri uri = FileProvider.getUriForFile(
            getContext(),
            getContext().getPackageName() + ".fileprovider",
            file
        );
        launchInstallerUri(uri, call);
    }

    private void launchInstallerUri(Uri uri, PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getContext().getPackageManager().canRequestPackageInstalls()) {
                Intent settings = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName())
                );
                settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(settings);
                call.reject("Permite instalar apps desconocidas y vuelve a intentar");
                return;
            }

            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);

            JSObject ret = new JSObject();
            ret.put("started", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Error al abrir instalador: " + e.getMessage());
        }
    }
}
