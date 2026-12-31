# SnapTrades Mobile App Build Guide (Android & iOS)

The `mobile/` folder holds the isolated **Capacitor** native wrapper (`io.snaptrades.app`) that loads **`https://snaptrades.io/?native=1`** with native splash screen, dark status bar, camera/mic/location permissions, and an offline fallback screen.

> **Important:** The root `server.mjs` and Render deployment remain **100% zero-dependency** and completely untouched.

---

## 1. Get an Installable Android APK Right Now (No Android Studio Needed!)

1. Upload `mobile/` and `.github/workflows/build-mobile.yml` to your GitHub repo and commit.
2. Open your repo on GitHub → click the **Actions** tab.
3. Click **Build Mobile Apps (Android & iOS)** on the left.
4. Click **Run workflow** → **Run workflow**.
5. When it turns green (~3–5 min), scroll to **Artifacts** and download **`SnapTrades-Android-APK`**.
6. Unzip it, send `app-debug.apk` to your Android phone, tap to install *(allow "Install unknown apps" if prompted)*.

---

## 2. Publish to Google Play Store ($25 USD one-time)

1. Sign up for a **Google Play Console** developer account ($25 once).
2. Install **Android Studio** (or build via GitHub Actions with a release keystore).
3. From `mobile/`, run:
   ```bash
   npx cap sync android
   npx cap open android
   ```
4. In Android Studio: **Build → Generate Signed App Bundle / APK → Android App Bundle (`.aab`)**.
5. Upload the `.aab` to Google Play Console → **Internal Testing / Production**.
6. Fill in Privacy Policy URL: `https://snaptrades.io/privacy?country=AU` (or `US`).

---

## 3. Publish to Apple App Store ($99 USD/year)

You do **not** have to buy a Mac — use either a Mac with Xcode or a cloud Mac builder (**Codemagic** free tier or GitHub Actions macOS):

1. Enroll in the **Apple Developer Program** ($99/yr).
2. Open `mobile/ios/App/App.xcodeproj` in Xcode (or connect your GitHub repo to **Codemagic** pointing to `mobile/ios/App`).
3. Set Signing Team, Bundle ID **`io.snaptrades.app`**, and Version `1.0.0`.
4. Archive & upload to **App Store Connect → TestFlight**.
5. Privacy Policy URL: `https://snaptrades.io/privacy?country=AU`.
6. **Tip for Apple review**: SnapTrades automatically hides Stripe checkout inside the native app (`native-app-mode`), so existing web subscribers sign in cleanly with zero Apple guideline violations.

---

## 4. Instant Updates

Because the app loads `https://snaptrades.io/?native=1`, every fix or feature you push to Render appears inside **both** the Android and iOS apps **immediately** — no app store resubmission needed unless you change native plugins or icons.
