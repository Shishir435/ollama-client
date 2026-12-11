import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import rootManifest from "../../../package.json" with { type: "json" }
import packageManifest from "../package.json" with { type: "json" }

const packageRoot = resolve(import.meta.dirname, "..")
const destination = resolve(
  packageRoot,
  packageManifest.publishConfig.directory
)
const manifest = {
  ...packageManifest,
  version: rootManifest.version,
  publishConfig: { access: packageManifest.publishConfig.access }
}
delete manifest.scripts
delete manifest.devDependencies

rmSync(destination, { recursive: true, force: true })
mkdirSync(destination, { recursive: true })
for (const file of manifest.files) {
  cpSync(resolve(packageRoot, file), resolve(destination, file), {
    recursive: true
  })
}
writeFileSync(
  resolve(destination, "package.json"),
  JSON.stringify(manifest, null, 2) + "\n"
)
