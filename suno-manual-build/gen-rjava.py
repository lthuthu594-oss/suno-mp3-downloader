"""Generate R.java for every package from the final aapt2 R.txt (full symbol table)."""
import os, re, sys, glob, xml.etree.ElementTree as ET

RTXT = os.path.expanduser("~/workspace/suno-manual-build/build/symbols/R.txt")
OUTBASE = os.path.expanduser("~/workspace/suno-manual-build/build/rjava")

PACKAGES = [
    "com.suno.mp3downloader.app",
    "com.getcapacitor.android",
    "com.capacitorjs.plugins.filesystem",
]
stage = os.path.expanduser("~/workspace/suno-manual-build/stage")
for man in sorted(glob.glob(os.path.join(stage, "*/AndroidManifest.xml"))):
    try:
        pkg = ET.parse(man).getroot().get("package")
        if pkg and pkg not in PACKAGES:
            PACKAGES.append(pkg)
    except Exception:
        pass

symbols = {}
order = []
with open(RTXT) as f:
    for line in f:
        line = line.strip()
        if not line:
            continue
        m = re.match(r"^int\[\] styleable (\S+) \{([^}]*)\}$", line)
        if m:
            name, vals = m.group(1), m.group(2).strip()
            t = "styleable"
            if t not in symbols:
                symbols[t] = []; order.append(t)
            symbols[t].append((name, vals, True))
            continue
        m = re.match(r"^int (\S+) (\S+) (\S+)$", line)
        if m:
            t, name, val = m.group(1), m.group(2), m.group(3)
            if t not in symbols:
                symbols[t] = []; order.append(t)
            symbols[t].append((name, val, False))
            continue
        print("UNPARSED:", line, file=sys.stderr)

for pkg in PACKAGES:
    d = os.path.join(OUTBASE, *pkg.split("."))
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "R.java"), "w") as out:
        out.write(f"package {pkg};\n\npublic final class R {{\n")
        for t in order:
            out.write(f"  public static final class {t} {{\n")
            for name, val, is_arr in symbols[t]:
                if is_arr:
                    vals = ", ".join(v.strip() for v in val.split(",") if v.strip())
                    out.write(f"    public static final int[] {name}={{{vals}}};\n")
                else:
                    out.write(f"    public static final int {name}={val};\n")
            out.write("  }\n")
        out.write("}\n")
    print(f"wrote {pkg}/R.java")

print(f"\n{len(PACKAGES)} packages, {sum(len(v) for v in symbols.values())} symbols")
