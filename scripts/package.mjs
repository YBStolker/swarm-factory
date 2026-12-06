import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { ZipArchive } from "archiver";

const target = "swarm-factory.zip";

/** Zips the static build at the archive root for itch.io. */
async function packageBuild() {
  await rm(target, { force: true });
  const output = createWriteStream(target);
  const archive = new ZipArchive({ zlib: { level: 9 } });
  const finished = new Promise((resolve, reject) => {
    output.on("close", resolve);
    archive.on("error", reject);
  });
  archive.pipe(output);
  archive.directory("dist/", false);
  await archive.finalize();
  await finished;
  console.log(`${target} is ready`);
}

await packageBuild();
