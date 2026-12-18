// 在 GitHub Actions 隔离工作区里根据模板生成项目（仅写入 $RUNNER_TEMP/<namespace>）
import fs from "node:fs";
import path from "node:path";

const [ws, template, prompt] = process.argv.slice(2);
if (!ws || !template || !prompt) { console.error("usage: build-task.mjs <workspace> <template> <prompt>"); process.exit(2); }
const appDir = path.join(ws, "app");
fs.rmSync(ws, { recursive: true, force: true });
fs.mkdirSync(appDir, { recursive: true });

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "\\'").replace(/\n/g, "\\n");

if (template === "android") {
  const title = "云枢 AI 生成应用";
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font-family:sans-serif;background:#171717;color:#f5f5f5;margin:0;padding:24px}h1{font-size:22px;color:#ff8a4c}p{line-height:1.8;white-space:pre-wrap}small{color:#a3a3a3;display:block;margin-top:24px}</style></head><body><h1>${title}</h1><p>${esc(prompt).replace(/&#10;|\n/g, "<br>")}</p><small>由 Agent Build Runner · GitHub Actions 编译生成</small></body></html>`;
  fs.writeFileSync(path.join(appDir, "settings.gradle"), `pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }\ndependencyResolutionManagement { repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS); repositories { google(); mavenCentral() } }\nrootProject.name = "AgentTaskApp"\ninclude ":app"\n`);
  fs.writeFileSync(path.join(appDir, "build.gradle"), `plugins {\n  id 'com.android.application' version '8.5.2' apply false\n}\n`);
  fs.mkdirSync(path.join(appDir, "app/src/main/java/com/yunshu/agent"), { recursive: true });
  fs.writeFileSync(path.join(appDir, "app/build.gradle"), `plugins { id 'com.android.application' }\nandroid {\n  namespace 'com.yunshu.agent'\n  compileSdk 34\n  defaultConfig { applicationId 'com.yunshu.agent.task'; minSdk 24; targetSdk 34; versionCode 1; versionName '1.0' }\n  compileOptions { sourceCompatibility JavaVersion.VERSION_17; targetCompatibility JavaVersion.VERSION_17 }\n}\n`);
  fs.writeFileSync(path.join(appDir, "app/src/main/AndroidManifest.xml"), `<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application android:label="${title}" android:theme="@android:style/Theme.Material.NoActionBar"><activity android:name=".MainActivity" android:exported="true"><intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter></activity></application></manifest>\n`);
  fs.writeFileSync(path.join(appDir, "app/src/main/java/com/yunshu/agent/MainActivity.java"), `package com.yunshu.agent;\nimport android.app.Activity;\nimport android.os.Bundle;\nimport android.webkit.WebView;\npublic class MainActivity extends Activity {\n  @Override protected void onCreate(Bundle b) {\n    super.onCreate(b);\n    WebView w = new WebView(this);\n    w.getSettings().setJavaScriptEnabled(false);\n    w.loadDataWithBaseURL(null, "${html.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]/g, " ")}", "text/html", "utf-8", null);\n    setContentView(w);\n  }\n}\n`);
} else {
  fs.writeFileSync(path.join(appDir, "index.html"), `<!doctype html><html><head><meta charset="utf-8"><title>Agent Task</title><style>body{font-family:sans-serif;background:#171717;color:#f5f5f5;padding:24px}h1{color:#ff8a4c}pre{white-space:pre-wrap;line-height:1.7}</style></head><body><h1>云枢 AI 生成页面</h1><pre>${esc(prompt)}</pre></body></html>`);
}
console.log("generated", template, "in", appDir);
