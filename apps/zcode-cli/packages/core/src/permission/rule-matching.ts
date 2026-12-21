export function wildcardToRegExp(
  pattern: string,
  options: { caseInsensitive?: boolean } = {},
): RegExp {
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}$`, options.caseInsensitive ? "i" : undefined);
}

/**
 * Normalize a Windows file path or glob rule subject for permission rule matching.
 * Preserves wildcards (`*`) while canonicalizing `/` vs `\`, extended-length prefixes,
 * Git Bash `/c/...` drive aliases, and drive-letter casing.
 */
export function normalizeWindowsPermissionFilePath(filePath: string): string {
  let normalized = filePath;
  const driveAliasMatch = normalized.match(/^\/([A-Za-z])(?:\/(.*))?$/);
  if (driveAliasMatch) {
    normalized = `${driveAliasMatch[1]!.toUpperCase()}:/${driveAliasMatch[2] ?? ""}`;
  }

  normalized = normalized.replaceAll("\\", "/");
  if (normalized.startsWith("//?/UNC/")) {
    normalized = `//${normalized.slice("//?/UNC/".length)}`;
  } else if (normalized.startsWith("//?/") && normalized.length >= 6 && normalized[5] === ":") {
    normalized = normalized.slice("//?/".length);
  }

  normalized = normalized.replace(/^([a-zA-Z]):/, (_, drive: string) => `${drive.toUpperCase()}:`);
  return normalized.normalize("NFC");
}

export function domainRuleSubject(url: string): string | undefined {
  try {
    const parsed = new URL(url.trim());
    const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
    return hostname.length > 0 ? `domain:${hostname}` : undefined;
  } catch {
    return undefined;
  }
}

export function webFetchRuleSubjects(url: string): string[] {
  const domain = domainRuleSubject(url);
  return domain ? [domain] : [];
}
