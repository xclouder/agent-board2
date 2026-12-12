import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const expo = join(dirname(require.resolve("expo/package.json")), "bin", "cli");
const android = join(app, "android");
const artifacts = fileURLToPath(new URL("../../../artifacts/", import.meta.url));
const abis = process.env.AGENTBOARD2_ANDROID_ABIS ?? "arm64-v8a,x86_64";
if (!/^(arm64-v8a|armeabi-v7a|x86_64|x86)(,(arm64-v8a|armeabi-v7a|x86_64|x86))*$/u.test(abis)) {
  throw new Error("AGENTBOARD2_ANDROID_ABIS must be a comma-separated Android ABI list");
}

function run(file, args, cwd) {
  const result = spawnSync(file, args, { cwd, stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${file} exited with status ${result.status}`);
}

run(process.execPath, [expo, "prebuild", "--platform", "android", "--no-install"], app);
const javaName = process.platform === "win32" ? "java.exe" : "java";
const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", javaName) : javaName;
run(java, [
  "-classpath", join(android, "gradle", "wrapper", "gradle-wrapper.jar"),
  "org.gradle.wrapper.GradleWrapperMain", ":app:assembleRelease",
  `-PreactNativeArchitectures=${abis}`,
], android);

mkdirSync(artifacts, { recursive: true });
const { expo: { version } } = JSON.parse(readFileSync(join(app, "app.json"), "utf8"));
if (!/^\d+\.\d+\.\d+$/u.test(version)) throw new Error("Invalid Android application version");
const apk = join(artifacts, `AgentBoard2-android-${version}.apk`);
const input = join(android, "app", "build", "outputs", "apk", "release", "app-release.apk");
const keystore = process.env.AGENTBOARD2_ANDROID_KEYSTORE;
if (keystore) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT ||
    (process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Android", "Sdk"));
  if (!sdk) throw new Error("Set ANDROID_HOME or ANDROID_SDK_ROOT for APK signing");
  if (!process.env.AGENTBOARD2_ANDROID_STORE_PASSWORD) throw new Error("Set AGENTBOARD2_ANDROID_STORE_PASSWORD");
  const tools = join(sdk, "build-tools");
  const signer = readdirSync(tools).sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
    .map((version) => join(tools, version, "lib", "apksigner.jar")).find(existsSync);
  if (!signer) throw new Error("Android build-tools must include apksigner.jar");
  const alias = process.env.AGENTBOARD2_ANDROID_KEY_ALIAS || "agentboard2";
  const credentials = ["--ks-pass", "env:AGENTBOARD2_ANDROID_STORE_PASSWORD"];
  if (process.env.AGENTBOARD2_ANDROID_KEY_PASSWORD) credentials.push("--key-pass", "env:AGENTBOARD2_ANDROID_KEY_PASSWORD");
  run(java, ["-jar", signer, "sign", "--ks", keystore, "--ks-key-alias", alias, ...credentials, "--out", apk, input], app);
  run(java, ["-jar", signer, "verify", apk], app);
} else {
  copyFileSync(input, apk);
}
console.log(apk);
