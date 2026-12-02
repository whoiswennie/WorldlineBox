import { describe, expect, it, vi } from "vitest";

import {
  buildCfHdrop,
  buildNsFilenamesPlist,
  detectFileClipboardPlatform,
  escapePlistString,
  parseCfHdrop,
  parseNsFilenamesPlist,
  readFilePathsFromClipboard,
  writeFilePathsToClipboard,
  type FileClipboardDeps,
} from "../../src/main/file-clipboard";

function makeDeps(
  overrides: Partial<FileClipboardDeps> & Pick<FileClipboardDeps, "platform">,
): FileClipboardDeps & {
  buffers: Map<string, Buffer>;
  text: string;
} {
  const buffers = new Map<string, Buffer>();
  let text = "";
  return {
    buffers,
    get text() {
      return text;
    },
    writeBuffer:
      overrides.writeBuffer ??
      ((format, buffer) => {
        // On Windows, Electron's clipboard.writeBuffer calls EmptyClipboard()
        // and replaces all previous formats on each invocation.
        if (overrides.platform === "win32") {
          buffers.clear();
        }
        buffers.set(format, Buffer.from(buffer));
      }),
    readBuffer:
      overrides.readBuffer ??
      ((format) => buffers.get(format) ?? Buffer.alloc(0)),
    hasFormat:
      overrides.hasFormat ?? ((format) => buffers.has(format)),
    clear:
      overrides.clear ??
      (() => {
        buffers.clear();
        text = "";
      }),
    writeText:
      overrides.writeText ??
      ((value) => {
        text = value;
      }),
    ...overrides,
    platform: overrides.platform,
  };
}

describe("file-clipboard (WorldlineBox-vgp)", () => {
  it('reads all real Win32 CF_HDROP entries before the Electron fallback and never guesses from plain text',()=>{
    const paths=['C:\\照片\\a.png','D:\\资料\\b.pdf'];
    const deps=makeDeps({platform:'win32',readNativeWin32:()=>paths});
    expect(readFilePathsFromClipboard(deps)).toEqual(paths);
    const fallback=makeDeps({platform:'win32',readNativeWin32:()=>null});fallback.writeText('C:\\looks-like-a-path.txt');
    expect(readFilePathsFromClipboard(fallback)).toEqual([]);
    fallback.writeBuffer('CF_HDROP',buildCfHdrop(paths));
    expect(readFilePathsFromClipboard(fallback)).toEqual(paths);
    const invalidNative=makeDeps({platform:'win32',readNativeWin32:()=>[]});invalidNative.writeBuffer('FileNameW',Buffer.from(paths[0]+'\0','utf16le'));
    expect(readFilePathsFromClipboard(invalidNative)).toEqual([]);
  });
  it("detects darwin / win32 / other", () => {
    expect(detectFileClipboardPlatform("darwin")).toBe("darwin");
    expect(detectFileClipboardPlatform("win32")).toBe("win32");
    expect(detectFileClipboardPlatform("linux")).toBe("other");
  });

  it("escapes plist special characters", () => {
    expect(escapePlistString('a&b<c>"d')).toBe("a&amp;b&lt;c&gt;&quot;d");
  });

  it("round-trips NSFilenamesPboardType plist", () => {
    const paths = ["/Users/me/Library/Assets/Hero", "/tmp/a & b.png"];
    const parsed = parseNsFilenamesPlist(buildNsFilenamesPlist(paths));
    expect(parsed).toEqual(paths);
  });

  it("round-trips CF_HDROP buffers", () => {
    const paths = ["C:\\Library\\Assets\\Hero", "D:\\shots\\a.png"];
    expect(parseCfHdrop(buildCfHdrop(paths))).toEqual(paths);
  });

  it("macOS write uses NSFilenamesPboardType without clobbering text write", () => {
    const deps = makeDeps({ platform: "darwin" });
    expect(
      writeFilePathsToClipboard(["/Users/me/Assets/Folder"], deps),
    ).toBe(true);
    expect(deps.hasFormat("NSFilenamesPboardType")).toBe(true);
    expect(deps.hasFormat("public.file-url")).toBe(true);
    expect(deps.text).toBe("");
    expect(readFilePathsFromClipboard(deps)).toEqual([
      "/Users/me/Assets/Folder",
    ]);
  });

  it("Windows write fails cleanly without falling back to writeBuffer when native Win32 fails", () => {
    const writeBuffer = vi.fn();
    const clear = vi.fn();
    const deps = makeDeps({
      platform: "win32",
      writeBuffer,
      clear,
      writeNativeWin32: () => false,
    });
    deps.buffers.set("CF_HDROP", buildCfHdrop(["C:\\Previous\\Keep.png"]));
    const target = "C:\\Library\\Assets\\Folder";
    expect(writeFilePathsToClipboard([target], deps, "cut")).toBe(false);
    expect(writeBuffer).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(deps.hasFormat("Preferred DropEffect")).toBe(false);
  });

  it("Windows write prefers the native CF_HDROP writer", () => {
    const native = vi.fn(() => true);
    const deps = makeDeps({ platform: "win32", writeNativeWin32: native });
    const target = "C:\\Library\\Assets\\Folder";
    expect(writeFilePathsToClipboard([target], deps)).toBe(true);
    expect(native).toHaveBeenCalledWith([target], "copy");
    // Electron fallback formats are not written when the native path succeeds.
    expect(deps.hasFormat("CF_HDROP")).toBe(false);
    expect(deps.hasFormat("FileNameW")).toBe(false);
  });

  it("rejects empty path lists", () => {
    const writeBuffer = vi.fn();
    const deps = makeDeps({ platform: "darwin", writeBuffer });
    expect(writeFilePathsToClipboard([], deps)).toBe(false);
    expect(writeBuffer).not.toHaveBeenCalled();
  });
});
