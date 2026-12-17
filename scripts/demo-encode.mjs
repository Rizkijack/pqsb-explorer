// Convert the newest demo recording (demo/raw/*.webm) to MP4.
import { execFileSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";

const dir = "demo/raw";
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".webm"))
  .map((f) => `${dir}/${f}`)
  .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
if (!files.length) {
  console.error("no webm in demo/raw: run `npm run demo:record` first");
  process.exit(1);
}
const input = files[0];
const out = "demo/pqsb-explorer-demo.mp4";
execFileSync(
  "ffmpeg",
  ["-hide_banner", "-loglevel", "error", "-y", "-i", input, "-c:v", "libx264", "-preset", "medium", "-crf", "22", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out],
  { stdio: "inherit" },
);
console.log("encoded:", out, "from", input);
