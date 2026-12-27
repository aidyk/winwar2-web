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

## License, Attribution & Disclaimer
- **Non-commercial fan preservation port:** This repository is a clean-room HTML5/CSS/JS reimplementation written for educational and retro-gaming preservation purposes. It does **not** include the original `WINWAR2.EXE` executable, installer, DLLs, or any registration/unlock keys.
- **Original game copyright:** *WinWar II 3.0* (1995) was created by **Dion Kurczek / Silicon Commander Games**. All original game artwork (map bitmaps, splash image, unit sprites, flags, UI icons), sound effects, and scenario data remain the property of their respective rightsholder(s).
- **Music attribution:** Background music is rendered from `fingal.mid`, based on Felix Mendelssohn's *The Hebrides ("Fingal's Cave"), Op. 26* (1830, public domain composition). The MIDI arrangement bundled with the original game is credited in-game to its original arranger (`David G. Baldwin`).
- **Event photographs:** The original optional `WWIIIMAG.ZIP` image pack is not publicly archived online. Replacement archival WWII event photographs in `assets/events/` were sourced from Wikimedia Commons / Wikipedia to match each original event caption.
- **No license granted for original assets:** This disclaimer does not claim ownership over or grant redistribution rights to the original 1995 game assets.
- **Takedown contact:** If you are the rightsholder and would like this repository or its hosted site removed or switched to a bring-your-own-assets setup, please open an issue on this repository and it will be promptly taken down.

