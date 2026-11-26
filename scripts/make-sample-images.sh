#!/bin/sh
# Renders the synthetic sample documents in data/files/ (macOS Quick Look). Re-run to recreate them.
set -e
out="$(cd "$(dirname "$0")/.." && pwd)/data/files"
tmp="$(mktemp -d)"
mkdir -p "$out"

cat > "$tmp/c1001-photo.svg" <<'EOF'
<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800">
  <rect width="800" height="800" fill="#9aa3ad"/>
  <rect x="0" y="560" width="800" height="240" fill="#55595e"/>
  <path d="M120 520 L120 330 Q130 250 230 240 L570 240 Q670 250 680 330 L680 520 Z" fill="#b3202a"/>
  <rect x="150" y="270" width="500" height="110" rx="12" fill="#2b3640"/>
  <rect x="130" y="400" width="90" height="50" rx="8" fill="#f2a33a"/>
  <path d="M580 400 L670 400 L670 450 L600 440 L615 425 L590 420 Z" fill="#7a1219"/>
  <path d="M600 405 L640 445 M620 402 L655 440" stroke="#222" stroke-width="4"/>
  <rect x="100" y="510" width="600" height="60" rx="10" fill="#333"/>
  <path d="M520 515 Q560 545 610 520 L640 560 L540 565 Z" fill="#555"/>
  <rect x="300" y="430" width="200" height="56" fill="#fff" stroke="#111" stroke-width="3"/>
  <text x="400" y="468" font-family="Helvetica" font-weight="bold" font-size="30" text-anchor="middle">MH14-CD-1020</text>
  <text x="20" y="780" font-family="Courier" font-size="26" fill="#ff0">2026-11-18 17:42</text>
</svg>
EOF

estimate() { # file plate desc1 amt1 desc2 amt2 total date [blur]
cat > "$tmp/$1.svg" <<EOF
<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800">
  <defs><filter id="blur"><feGaussianBlur stdDeviation="${9:-0}"/></filter></defs>
  <g filter="url(#blur)">
  <rect width="800" height="800" fill="#fffef8"/>
  <text x="40" y="70" font-family="Helvetica" font-weight="bold" font-size="34">Shree Auto Works, Pune</text>
  <text x="40" y="110" font-family="Helvetica" font-size="22">REPAIR ESTIMATE · Date: $8</text>
  <text x="40" y="170" font-family="Helvetica" font-size="24">Vehicle registration: $2</text>
  <line x1="40" y1="200" x2="760" y2="200" stroke="#000"/>
  <text x="40" y="250" font-family="Helvetica" font-size="24">$3</text><text x="760" y="250" font-family="Helvetica" font-size="24" text-anchor="end">₹$4</text>
  <text x="40" y="300" font-family="Helvetica" font-size="24">$5</text><text x="760" y="300" font-family="Helvetica" font-size="24" text-anchor="end">₹$6</text>
  <line x1="40" y1="330" x2="760" y2="330" stroke="#000"/>
  <text x="40" y="380" font-family="Helvetica" font-weight="bold" font-size="28">TOTAL</text><text x="760" y="380" font-family="Helvetica" font-weight="bold" font-size="28" text-anchor="end">₹$7</text>
  <text x="40" y="700" font-family="Helvetica" font-style="italic" font-size="22">Authorised signature: R. Kale</text>
  </g>
</svg>
EOF
}
estimate c1001-estimate "MH14-CD-1020" "Rear bumper: replace and paint" "9,500" "Tail light assembly (right)" "2,500" "12,000" "2026-11-18"
estimate c1004-estimate "MH14-EF-3301" "Front bumper: replace and paint" "17,000" "Bonnet: repair and paint" "12,000" "29,000" "2026-11-21"
estimate blurred-estimate "MH14-GH-7788" "Door panel: replace" "14,000" "Paint" "6,000" "20,000" "2026-11-20" 9

for f in c1001-photo c1001-estimate c1004-estimate blurred-estimate; do
  qlmanage -t -s 800 -o "$tmp" "$tmp/$f.svg" >/dev/null 2>&1
  mv "$tmp/$f.svg.png" "$out/$f.png"
done
rm -rf "$tmp"
ls -l "$out"
