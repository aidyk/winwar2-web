# WinWar II 3.0 (Web Port)

Standalone HTML5/CSS/JS web port of **WinWar II 3.0** (originally © 1995 Silicon Commander Games).

## Local Play
```bash
python3 -m http.server 8766 --bind 127.0.0.1
```
Then open `http://127.0.0.1:8766/`.

## Features
- 16 regional continent map layers (`2650×1200` board) with Mini World Map & Zoom (`Fit`, `0.5x`, `1x`, `+`, `-`)
- All 114 explicit land & sea zones with beveled borders, nation tabs, facilities, and color-coded stacked unit counts
- Active / Reserve unit management, 3-column Build Forces modal, Transports & Amphibious Assaults, Strategic & Atomic Bombing, Shore Bombardment, Japanese Kamikaze, Vichy France, Resource Granting, National Commitment
- All 9 original `.WAV` sound effects + rendered *Fingal's Cave* (`fingal.mp3`) looping BGM with toolbar toggles
- Drag map to scroll (enabled by default), browser Save/Load & JSON Export/Import
- AI powered by the original `rules.txt` target weights
