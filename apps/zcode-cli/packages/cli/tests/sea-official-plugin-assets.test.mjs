import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  collectSeaOfficialPluginAssets,
  officialSeaPlugins,
} from "../scripts/sea-official-plugin-assets.mjs";

test("includes non-SaaS local official plugins in SEA assets and excludes Chromium/SaaS plugins", async () => {
  const stagingDirectory = await mkdtemp(join(tmpdir(), "zcode-sea-plugin-assets-"));
  const root = join(import.meta.dirname, "../../..");

  try {
    const { manifest } = await collectSeaOfficialPluginAssets({
      root,
      stagingDirectory,
    });
    for (const excluded of [
      "browser-use",
      "node-repl-host",
      "computer-use",
      "image-search",
      "zcode-site",
      "documents",
      "pdf",
      "presentations",
      "spreadsheets",
    ]) {
      assert.equal(
        manifest.plugins.some((plugin) => plugin.name === excluded),
        false,
        `excluded plugin ${excluded} should not be in SEA manifest`,
      );
    }

    const creator = manifest.plugins.find((plugin) => plugin.name === "plugin-creator");
    assert.ok(creator, "missing plugin-creator SEA manifest entry");
    for (const path of [
      ".zcode-plugin/plugin.json",
      "skills/plugin-creator/SKILL.md",
      "skills/plugin-creator/scripts/create-basic-plugin.mjs",
      "skills/plugin-creator/scripts/marketplace-files.mjs",
      "skills/plugin-creator/scripts/upsert-dev-marketplace.mjs",
      "skills/plugin-creator/scripts/scaffold-files.mjs",
      "skills/plugin-creator/scripts/validate-plugin.mjs",
      "skills/plugin-creator/references/plugin-json-spec.md",
      "skills/plugin-creator/references/installing-and-updating.md",
    ])
      assert.ok(
        creator.files.some((file) => file.path === path),
        `missing ${path}`,
      );

    for (const expectedName of [
      "visualize",
      "android-emulator",
      "ios-simulator",
      "restore-legacy-sessions",
      "skill-creator",
      "plugin-creator",
      "zcode-guide",
      "design",
      "superpowers",
    ]) {
      const entry = officialSeaPlugins.find((plugin) => plugin.name === expectedName);
      assert.ok(entry, `missing officialSeaPlugins entry for ${expectedName}`);
      const manifestPlugin = manifest.plugins.find((plugin) => plugin.name === expectedName);
      assert.ok(manifestPlugin, `missing ${expectedName} SEA manifest entry`);
      const packageVersion = JSON.parse(
        await readFile(join(root, entry.rootPath, "package.json"), "utf8"),
      ).version;
      assert.equal(
        manifestPlugin.version,
        packageVersion,
        `${entry.name}: SEA manifest version drifted from package.json`,
      );
    }
  } finally {
    await rm(stagingDirectory, { force: true, recursive: true });
  }
});

test("rejects a design SEA seed missing skills/design/SKILL.md", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zcode-sea-design-missing-"));
  const root = join(directory, "root");
  const stagingDirectory = join(directory, "staging");
  try {
    for (const plugin of officialSeaPlugins) {
      await writeTestFile(root, `${plugin.rootPath}/.zcode-plugin/plugin.json`, "{}");
      for (const path of plugin.requiredSeedPaths ?? []) {
        if (plugin.name === "design" && path === "skills/design/SKILL.md") continue;
        await writeTestFile(root, `${plugin.rootPath}/${path}`, "fixture");
      }
    }
    await assert.rejects(collectSeaOfficialPluginAssets({ root, stagingDirectory }), (error) => {
      assert.ok(error.message.includes("Missing design required seed asset"));
      assert.ok(error.message.replaceAll("\\", "/").endsWith("skills/design/SKILL.md"));
      return true;
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

async function writeTestFile(root, relativePath, content) {
  const filePath = join(root, ...String(relativePath).split("/"));
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content, "utf8");
}
