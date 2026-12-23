# Third-party notices

## PSXPackager / Popstation

`server/lib/pbp/writer.js` and the template files `server/lib/pbp/data1.bin`, `data2.bin` and `data3.bin` are ported from [PSXPackager](https://github.com/RupertAvery/PSXPackager), itself based on popstation and popstation-md.

MIT License — Copyright (c) 2020 David Khristepher Santos

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

The PSP loader (DATA.PSP) and PGD.BIN are **not** included. Users supply them from their own PS1 Classic.

## Interface

The stylesheet, layout and most icons are shared with Arca (IanBauters/arca). The duck icon comes from [Material Design Icons](https://pictogrammers.com/library/mdi/) by Pictogrammers, Apache License 2.0.

## Tools in the Docker image

chdman (MAME, BSD-3-Clause / GPL-2.0), 7-Zip (LGPL), Poppler (GPL), Ghostscript (AGPL), [Tesseract OCR](https://github.com/tesseract-ocr/tesseract) with its English and Dutch language data (Apache-2.0), installed from Ubuntu packages.

## Scan processing

Flatbed scans are analysed with [OpenCV](https://opencv.org) (Apache-2.0) in its WebAssembly build [@techstark/opencv-js](https://github.com/TechStark/opencv-js) (Apache-2.0). Text recognition (for orientation, page numbers and the PlayStation logo block) uses Tesseract. Manual texts that you add are kept only on your own NAS.

## Barcodes

Barcodes on your case scans are read with [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) (MIT), a build of [ZXing-C++](https://github.com/zxing-cpp/zxing-cpp) (Apache-2.0), on the NAS without going online. Barcodes per disc are also read from [redump.org](http://redump.org) disc pages.

## PlayStation DataCenter

Game information, covers and screenshots are fetched at runtime from [psxdatacenter.com](https://psxdatacenter.com) and stored only on your own NAS. The site states its content may be reused as long as the source is mentioned; the vault shows "PlayStation DataCenter" next to everything it fetched. Covers and screenshots remain the property of their owners.

## Box art

Covers for games without one are fetched at runtime from [libretro-thumbnails](https://github.com/libretro-thumbnails/Sony_-_PlayStation) and stored only on your own NAS. Box art remains the property of its owners.

## Disc console image

The SD card image is Raspberry Pi OS Lite with these added: [RetroArch](https://github.com/libretro/RetroArch) (GPL-3.0, from the Raspberry Pi OS/Debian packages), the [PCSX ReARMed](https://github.com/libretro/pcsx_rearmed) libretro core (GPL-2.0, libretro buildbot), [retroarch-joypad-autoconfig](https://github.com/libretro/retroarch-joypad-autoconfig) controller profiles, cage (MIT), Node.js and sharp (Apache-2.0). No BIOS is included: add your own on the vault's Console page.
