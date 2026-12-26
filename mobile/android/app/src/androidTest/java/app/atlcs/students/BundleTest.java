package app.atlcs.students;

import static org.junit.Assert.*;
import android.content.Context;
import android.content.res.AssetManager;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.InputStream;
import java.util.Arrays;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class BundleTest {
    @Test
    public void installedPackageContainsOnlyPublicShell() throws Exception {
        Context app = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertEquals("app.atlcs.students", app.getPackageName());
        AssetManager assets = app.getAssets();
        for (String file : new String[]{"index.html", "mobile.js", "app.js", "features/account-entry.js"}) {
            try (InputStream stream = assets.open("public/" + file)) {
                assertTrue(file, stream.read() != -1);
            }
        }
        assertArrayEquals(new String[]{"word-counts.js"}, assets.list("public/assets/rcv"));
        for (String name : assets.list("public/assets")) {
            assertFalse(name, name.endsWith(".json") || Arrays.asList("bible", "ebooks").contains(name));
        }
    }
}
