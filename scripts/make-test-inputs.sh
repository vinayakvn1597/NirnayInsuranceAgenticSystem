#!/bin/sh
# Renders the test-pack images in test-inputs/ (synthetic documents, macOS Quick Look).
# Re-run to recreate them. See test-inputs/README.md for the scenarios that use them.
set -e
out="$(cd "$(dirname "$0")/.." && pwd)/test-inputs"
tmp="$(mktemp -d)"
mkdir -p "$out"

car() { # file plate body-colour date-stamp damage(rear|side|front)
  case "$5" in
    rear)  dmg='<path d="M580 400 L670 400 L670 450 L600 440 L615 425 L590 420 Z" fill="#222"/><path d="M520 515 Q560 545 610 520 L640 560 L540 565 Z" fill="#555"/>' ;;
    side)  dmg='<path d="M170 285 L330 285 L300 360 L250 320 L210 370 Z" fill="#dfe6ec" opacity=".9"/><path d="M180 290 L320 370 M200 360 L300 290 M250 285 L240 375" stroke="#fff" stroke-width="3"/>' ;;
    front) dmg='<path d="M120 380 Q200 430 160 520 L120 520 Z" fill="#333"/><path d="M140 400 L190 470 M150 450 L200 420" stroke="#111" stroke-width="5"/>' ;;
  esac
  cat > "$tmp/$1.svg" <<EOF
<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800">
  <rect width="800" height="800" fill="#a9b2bb"/>
  <rect x="0" y="560" width="800" height="240" fill="#55595e"/>
  <path d="M120 520 L120 330 Q130 250 230 240 L570 240 Q670 250 680 330 L680 520 Z" fill="$3"/>
  <rect x="150" y="270" width="500" height="110" rx="12" fill="#2b3640"/>
  <rect x="130" y="400" width="90" height="50" rx="8" fill="#f2a33a"/>
  <rect x="580" y="400" width="90" height="50" rx="8" fill="#f2a33a"/>
  <rect x="100" y="510" width="600" height="60" rx="10" fill="#333"/>
  $dmg
  <rect x="290" y="430" width="220" height="56" fill="#fff" stroke="#111" stroke-width="3"/>
  <text x="400" y="468" font-family="Helvetica" font-weight="bold" font-size="30" text-anchor="middle">$2</text>
  <text x="20" y="780" font-family="Courier" font-size="26" fill="#ff0">$4</text>
</svg>
EOF
}

doc() { # file header title idLabel id line1 amt1 line2 amt2 total date [blur]
  cat > "$tmp/$1.svg" <<EOF
<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800">
  <defs><filter id="blur"><feGaussianBlur stdDeviation="${12:-0}"/></filter></defs>
  <g filter="url(#blur)">
  <rect width="800" height="800" fill="#fffef8"/>
  <text x="40" y="70" font-family="Helvetica" font-weight="bold" font-size="34">$2</text>
  <text x="40" y="110" font-family="Helvetica" font-size="22">$3 · Date: ${11}</text>
  <text x="40" y="170" font-family="Helvetica" font-size="24">$4: $5</text>
  <line x1="40" y1="200" x2="760" y2="200" stroke="#000"/>
  <text x="40" y="250" font-family="Helvetica" font-size="24">$6</text><text x="760" y="250" font-family="Helvetica" font-size="24" text-anchor="end">₹$7</text>
  <text x="40" y="300" font-family="Helvetica" font-size="24">$8</text><text x="760" y="300" font-family="Helvetica" font-size="24" text-anchor="end">₹$9</text>
  <line x1="40" y1="330" x2="760" y2="330" stroke="#000"/>
  <text x="40" y="380" font-family="Helvetica" font-weight="bold" font-size="28">TOTAL</text><text x="760" y="380" font-family="Helvetica" font-weight="bold" font-size="28" text-anchor="end">₹${10}</text>
  <text x="40" y="700" font-family="Helvetica" font-style="italic" font-size="22">Authorised signature</text>
  </g>
</svg>
EOF
}

# T1 clean claim
car t1-photo "MH14-JK-2208" "#2a5db0" "2026-11-24 09:15" rear
doc t1-estimate "Shree Auto Works, Pune" "REPAIR ESTIMATE" "Vehicle registration" "MH14-JK-2208" \
  "Rear bumper: replace and paint" "11,000" "Tail light assembly (left)" "3,500" "14,500" "2026-11-24"
# T2 wrong files: photo of another car, estimate total differs from the claim
car t2-photo "MH12-XY-9034" "#e0e0e0" "2026-11-22 18:03" front
doc t2-estimate "Deccan Motors, Pune" "REPAIR ESTIMATE" "Vehicle registration" "MH12-PQ-6612" \
  "Front bumper: replace and paint" "19,000" "Headlamp (right)" "7,000" "26,000" "2026-11-22"
# T3 theft from a car: police report sent later
car t3-photo "MH14-LM-5120" "#3c3c3c" "2026-11-23 07:40" side
doc t3-estimate "Shree Auto Works, Pune" "REPAIR ESTIMATE" "Vehicle registration" "MH14-LM-5120" \
  "Front door glass (left): replace" "6,500" "Stereo head unit: replace" "11,500" "18,000" "2026-11-23"
cat > "$tmp/t3-police-report.svg" <<'EOF'
<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800">
  <rect width="800" height="800" fill="#fbfaf4"/>
  <text x="400" y="70" font-family="Helvetica" font-weight="bold" font-size="32" text-anchor="middle">PUNE CITY POLICE</text>
  <text x="400" y="110" font-family="Helvetica" font-size="24" text-anchor="middle">First Information Report (FIR)</text>
  <line x1="40" y1="140" x2="760" y2="140" stroke="#000" stroke-width="2"/>
  <text x="40" y="200" font-family="Helvetica" font-size="24">FIR No.: 1187/2026          Police station: Kothrud</text>
  <text x="40" y="250" font-family="Helvetica" font-size="24">Date of report: 2026-11-23   Date of offence: 2026-11-23</text>
  <text x="40" y="300" font-family="Helvetica" font-size="24">Complainant: Sameer Kulkarni</text>
  <text x="40" y="350" font-family="Helvetica" font-size="24">Vehicle registration: MH14-LM-5120</text>
  <text x="40" y="400" font-family="Helvetica" font-size="24">Offence: Theft from vehicle (window broken,</text>
  <text x="40" y="435" font-family="Helvetica" font-size="24">stereo head unit stolen) while parked overnight.</text>
  <text x="40" y="700" font-family="Helvetica" font-style="italic" font-size="22">Duty officer: S.I. P. Jadhav</text>
  <circle cx="640" cy="660" r="60" fill="none" stroke="#1d3f8f" stroke-width="4"/>
  <text x="640" y="668" font-family="Helvetica" font-size="18" fill="#1d3f8f" text-anchor="middle">KOTHRUD P.S.</text>
</svg>
EOF
# T4 fraud: estimate for a car with an earlier claim (the photo is T1's, reused)
doc t4-estimate "Deccan Motors, Pune" "REPAIR ESTIMATE" "Vehicle registration" "MH12-AB-4455" \
  "Front bumper and grille: replace" "24,000" "Bonnet: repair and paint" "12,000" "36,000" "2026-11-20"
# T5 blurred estimate, then a clear copy
car t5-photo "MH14-GH-7788" "#7a8c3a" "2026-11-20 13:22" side
doc t5-estimate-blurry "Shree Auto Works, Pune" "REPAIR ESTIMATE" "Vehicle registration" "MH14-GH-7788" \
  "Door panel: replace" "14,000" "Paint" "6,000" "20,000" "2026-11-20" 9
doc t5-estimate-clear "Shree Auto Works, Pune" "REPAIR ESTIMATE" "Vehicle registration" "MH14-GH-7788" \
  "Door panel: replace" "14,000" "Paint" "6,000" "20,000" "2026-11-20"
# T6 home flood, large amount
cat > "$tmp/t6-photo.svg" <<'EOF'
<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800">
  <rect width="800" height="800" fill="#e9e2d0"/>
  <rect x="60" y="180" width="300" height="320" fill="#c8a97e"/><rect x="80" y="200" width="125" height="130" fill="#b5926a"/><rect x="215" y="200" width="125" height="130" fill="#b5926a"/>
  <rect x="440" y="120" width="280" height="200" fill="#bcd3e6" stroke="#fff" stroke-width="10"/>
  <rect x="0" y="470" width="800" height="330" fill="#6f7f5a" opacity=".85"/>
  <path d="M0 470 Q100 455 200 470 T400 470 T600 470 T800 470" fill="none" stroke="#dfe7cf" stroke-width="4"/>
  <rect x="60" y="500" width="300" height="80" fill="#8a6b47" opacity=".5"/>
  <text x="20" y="780" font-family="Courier" font-size="26" fill="#ff0">2026-11-25 06:50</text>
</svg>
EOF
doc t6-contractor-estimate "Coastal Home Repairs, Mumbai" "CONTRACTOR ESTIMATE" "Property" "PROP-MUM-9102" \
  "Ground-floor flooring: remove and relay" "1,25,000" "Kitchen units: replace" "95,000" "2,20,000" "2026-11-25"

for f in t1-photo t1-estimate t2-photo t2-estimate t3-photo t3-estimate t3-police-report t4-estimate \
         t5-photo t5-estimate-blurry t5-estimate-clear t6-photo t6-contractor-estimate; do
  qlmanage -t -s 800 -o "$tmp" "$tmp/$f.svg" >/dev/null 2>&1
  mv "$tmp/$f.svg.png" "$out/$f.png"
done
rm -rf "$tmp"
ls -l "$out"
