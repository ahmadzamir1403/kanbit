use super::*;

const WHITE: u32 = 0xeff6ff;
const MUTED: u32 = 0x9aaec8;
const AQUA: u32 = 0x71e6fa;
const GOLD: u32 = 0xffce70;

fn age(now: i64, when: i64) -> String {
    let mins = now.saturating_sub(when) / 60000;
    match mins {
        ..=0 => "just now".into(),
        1..=59 => format!("{mins}m ago"),
        60..=1439 => format!("{}h ago", mins / 60),
        _ => format!("{}d ago", mins / 1440),
    }
}

fn count(n: u32) -> String {
    if n > 999 {
        "999+".to_string()
    } else {
        n.to_string()
    }
}

// Keep one top-down BGRA DIB and its original pixels. Each reveal reuses the
// text and gradient, changing only the crop and the rounded lower edge.
pub(super) struct Surface {
    fonts: [HFONT; 4],
    dc: HDC,
    bitmap: HBITMAP,
    old: HGDIOBJ,
    bits: *mut u32,
    source: Vec<u32>,
    width: i32,
    pub scale: f64,
}

impl Drop for Surface {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.old);
            DeleteObject(self.bitmap);
            for font in self.fonts {
                if !font.is_null() {
                    DeleteObject(font);
                }
            }
            DeleteDC(self.dc);
        }
    }
}

impl Surface {
    pub unsafe fn new(scale: f64) -> Option<Self> {
        let width = (480. * scale).round() as i32;
        let height = (MAX_HEIGHT as f64 * scale).round() as i32;
        if !(0.1..=5.).contains(&scale) {
            return None;
        }
        let dc = CreateCompatibleDC(null_mut());
        if dc.is_null() {
            return None;
        }
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as _,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut data = null_mut();
        let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut data, null_mut(), 0);
        if bitmap.is_null() || data.is_null() {
            if !bitmap.is_null() {
                DeleteObject(bitmap);
            }
            DeleteDC(dc);
            return None;
        }
        let old = SelectObject(dc, bitmap);
        SetBkMode(dc, TRANSPARENT as _);
        let source = vec![0; (width * height) as usize];
        let fonts = [12, 13, 14, 15].map(|size| {
            CreateFontW(
                -((size as f64 * scale).round() as i32),
                0,
                0,
                0,
                if size >= 13 { 600 } else { 500 },
                0,
                0,
                0,
                1,
                0,
                0,
                ANTIALIASED_QUALITY as _,
                0,
                w!("Segoe UI"),
            )
        });
        Some(Self {
            fonts,
            dc,
            bitmap,
            old,
            bits: data.cast(),
            source,
            width,
            scale,
        })
    }

    fn px(&self, v: i32) -> i32 {
        (v as f64 * self.scale).round() as i32
    }

    unsafe fn label(&self, text: &str, bounds: [i32; 4], size: i32, color: u32, align: u32) {
        let font = self.fonts[(size - 12).clamp(0, 3) as usize];
        if font.is_null() {
            return;
        }
        let old = SelectObject(self.dc, font);
        SetTextColor(self.dc, color.swap_bytes() >> 8);
        let [left, top, right, bottom] = bounds.map(|v| self.px(v));
        let mut rect = RECT {
            left,
            top,
            right,
            bottom,
        };
        let text: Vec<_> = text.encode_utf16().collect();
        DrawTextW(
            self.dc,
            text.as_ptr(),
            text.len() as i32,
            &mut rect,
            align | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX,
        );
        SelectObject(self.dc, old);
    }

    pub unsafe fn paint(&mut self, s: &Summary, now: i64) {
        let (status, color, detail) = match s.sync {
            Sync::Idle => match s.synced {
                Some(t) => ("Synced", 0x68e7b2, format!("Synced {}", age(now, t))),
                None => ("Idle", MUTED, "Awaiting first sync".into()),
            },
            Sync::Syncing => ("Syncing", AQUA, "Syncing with GitHub".into()),
            Sync::Warning => ("Partial", GOLD, "Some repositories failed".into()),
            Sync::Error => ("Failed", 0xff8787, "Sync failed".into()),
        };
        let has_new = s.new_count > 0;
        let pixels = std::slice::from_raw_parts_mut(self.bits, self.source.len());
        for (i, pixel) in pixels.iter_mut().enumerate() {
            let x = (i as i32 % self.width) as f64 / self.scale;
            let y = (i as i32 / self.width) as f64 / self.scale;
            let gradient = (12. * (1. - y / MAX_HEIGHT as f64)).round() as u32;
            *pixel = if (x - 68.).abs() + (y - 22.).abs() < 6. {
                AQUA
            } else if (x - 364.).powi(2) + (y - 22.).powi(2) < 11. {
                color
            } else if has_new && (x - 321.).abs() < 28. && (y - 22.).abs() < 11. {
                0x443723
            } else if (44. ..45.).contains(&y) && (18. ..462.).contains(&x) {
                0x304153
            } else if y >= 88.
                && (16. ..464.).contains(&x)
                && (y - 88.) % 64. < 56.
                && y < 88. + 64. * s.rows.len() as f64
            {
                0x1b283b
            } else {
                0x0b111d + gradient * 0x010102
            };
        }
        self.label("Kanbit", [79, 0, 133, 44], 15, WHITE, DT_LEFT);
        let ranges = if has_new {
            [(127, 214), (214, 291)]
        } else {
            [(140, 236), (236, 342)]
        };
        for ((left, right), (n, name)) in ranges
            .into_iter()
            .zip([(s.assigned, "Assigned"), (s.unread, "Unread")])
        {
            self.label(
                &format!("{} {name}", count(n)),
                [left, 0, right, 44],
                12,
                WHITE,
                DT_CENTER,
            );
        }
        if has_new {
            let badge = if s.new_count > 99 {
                "99+ New".to_string()
            } else {
                format!("+{} New", s.new_count)
            };
            self.label(&badge, [292, 0, 350, 44], 12, GOLD, DT_CENTER);
        }
        self.label(status, [373, 0, 428, 44], 13, color, DT_LEFT);
        self.label(&detail, [22, 45, 320, 88], 14, color, DT_LEFT);
        self.label("Restore  \u{2193}", [320, 45, 458, 88], 13, MUTED, DT_RIGHT);
        for (index, issue) in s.rows.iter().take(3).enumerate() {
            let y = 88 + index as i32 * 64;
            if issue.is_new {
                self.label("NEW", [28, y + 3, 65, y + 30], 12, GOLD, DT_LEFT);
            }
            let left = if issue.is_new { 70 } else { 29 };
            self.label(
                &format!("#{}  {}", issue.number, issue.title),
                [left, y + 3, 450, y + 30],
                15,
                WHITE,
                DT_LEFT,
            );
            self.label(&issue.reason, [29, y + 28, 146, y + 52], 12, AQUA, DT_LEFT);
            self.label(&issue.repo, [149, y + 28, 358, y + 52], 12, MUTED, DT_LEFT);
            self.label(
                &age(now, issue.at),
                [360, y + 28, 450, y + 52],
                12,
                MUTED,
                DT_RIGHT,
            );
        }
        GdiFlush();
        // GDI has finished writing the DIB. Reborrow only after the flush.
        let pixels = std::slice::from_raw_parts(self.bits, self.source.len());
        for (dst, src) in self.source.iter_mut().zip(pixels.iter()) {
            *dst = *src | 0xff000000;
        }
    }

    pub unsafe fn present(
        &mut self,
        hwnd: HWND,
        screen: RECT,
        width: i32,
        height: i32,
        reveal: u8,
        glow: u8,
    ) {
        if height <= 0
            || width <= 0
            || width > self.width
            || height > self.source.len() as i32 / self.width
        {
            return;
        }
        let x0 = (self.width - width) / 2;
        let radius = self.px(16).min(height);
        let pixels = std::slice::from_raw_parts_mut(self.bits, self.source.len());
        // Keep the HWND and text at fixed physical coordinates. Transparent
        // pixels outside the animated outline pass pointer events through.
        pixels.fill(0);
        let stride = self.width as usize;
        let header = self.px(44);
        for y in 0..height {
            let start = (y * self.width + x0) as usize;
            let range = start..start + width as usize;
            if y < header {
                pixels[range.clone()].copy_from_slice(&self.source[range]);
            } else {
                let (begin, end) = if y < self.px(88) {
                    (145, 205)
                } else {
                    (194, 255)
                };
                let mix = ((reveal as i32 - begin) * 256 / (end - begin)).clamp(0, 256) as u32;
                let src = &self.source[range.clone()];
                let dst = &mut pixels[range];
                match mix {
                    0 => dst.fill(0xff131b2b),
                    256 => dst.copy_from_slice(src),
                    _ => {
                        for (out, &c) in dst.iter_mut().zip(src) {
                            let blend = |mask: u32| {
                                (((c & mask) * mix + (0x131b2b & mask) * (256 - mix)) >> 8) & mask
                            };
                            *out = 0xff000000 | blend(0xff00ff) | blend(0xff00);
                        }
                    }
                }
            }
        }
        for y in height - radius..height {
            let row = (y * self.width + x0) as usize;
            for x in 0..radius {
                let d = ((radius - x) as f64 - 0.5).hypot((y - height + radius) as f64 + 0.5);
                let a = (255. * (radius as f64 + 0.5 - d).clamp(0., 1.)) as u32;
                for idx in [row + x as usize, row + (width - 1 - x) as usize] {
                    let c = pixels[idx];
                    pixels[idx] = (a << 24)
                        | ((((c >> 16 & 255) * a / 255) << 16) | ((c & 255) * a / 255))
                        | (((c & 0xff00) * a / 255) & 0xff00);
                }
            }
        }
        let start = ((height - 1) * self.width + x0 + radius) as usize;
        pixels[start..start + (width - 2 * radius) as usize].fill(0xff385672);
        if glow > 0 {
            let accent = 0xff473922 + (glow as u32) * 0x020100;
            for y in self.px(11)..self.px(33) {
                for x in self.px(293)..self.px(349) {
                    let p = &mut pixels[(y * self.width + x) as usize];
                    if *p == 0xff443723 {
                        *p = accent;
                    }
                }
            }
        }
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as _,
            BlendFlags: 0,
            SourceConstantAlpha: 248,
            AlphaFormat: AC_SRC_ALPHA as _,
        };
        let pos = POINT {
            x: center(screen) - self.width / 2,
            y: screen.top,
        };
        UpdateLayeredWindow(
            hwnd,
            null_mut(),
            &pos,
            &SIZE {
                cx: self.width,
                cy: (self.source.len() / stride) as i32,
            },
            self.dc,
            &POINT::default(),
            0,
            &blend,
            ULW_ALPHA,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn relative_times_and_large_counts() {
        assert_eq!(age(0, 100), "just now");
        assert_eq!(age(120000, 0), "2m ago");
        assert_eq!(age(7200000, 0), "2h ago");
        assert_eq!(count(1234), "999+");
    }
}
