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

const HEADER: u32 = 0x131923;
const BADGE: u32 = 0x443723;

fn mix_rgb(a: u32, b: u32, weight: u32) -> u32 {
    let blend = |mask| (((a & mask) * (256 - weight) + (b & mask) * weight) >> 8) & mask;
    blend(0xff00ff) | blend(0xff00)
}

// Signed distances in logical pixels keep the small glyphs smooth at fractional DPI.
fn pill_pixel(x: f64, y: f64, scale: f64, new: bool, status: u32) -> u32 {
    let paint = |d: f64, color| {
        mix_rgb(
            HEADER,
            color,
            ((0.5 - d * scale).clamp(0., 1.) * 256.) as u32,
        )
    };
    let y = y - 20.;
    if x < 38. {
        let u = (x - 24.).abs();
        let v = y.abs();
        // Faceted Kanbit diamond.
        return paint(
            (u + v - 8.5) * std::f64::consts::FRAC_1_SQRT_2,
            if y < 0. { AQUA } else { 0x36bcd8 },
        );
    }
    if x < 50. {
        return paint(((x - 44.).abs() - 0.5).max(y.abs() - 8.), 0x354050);
    }
    let person = if new { 64. } else { 80. };
    let mail = if new { 129. } else { 166. };
    if (x - person).abs() < 10. {
        let u = x - person;
        let head = (u.hypot(y + 3.6) - 3.1).abs();
        let shoulders = ((u.hypot(y - 7.8) - 6.2).abs()).max(y - 6.5);
        return paint(head.min(shoulders) - 0.85, 0xb8c9df);
    }
    if (x - mail).abs() < 10. {
        let u = (x - mail).abs();
        let edge = (u - 5.).max(0.).hypot((y.abs() - 3.).max(0.)) - 2.;
        let flap = ((y - 1. + 0.7 * u).abs() * 0.82).max(u - 6.5);
        return paint(edge.abs().min(flap) - 0.8, 0xb8c9df);
    }
    if new && (x - 209.).abs() < 27. {
        return paint(((x - 209.).abs() - 13.).max(0.).hypot(y) - 11., BADGE);
    }
    let dot = (x - 249.).hypot(y);
    if dot < 5. {
        paint(dot - 3.7, status)
    } else {
        paint(dot - 7., mix_rgb(HEADER, status, 35))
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
    compact: Vec<u32>,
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
            compact: Vec::new(),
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
        let badge = if s.new_count > 99 {
            "99+".to_string()
        } else {
            format!("+{}", s.new_count)
        };
        let header_len = (self.px(44) * self.width) as usize;
        let compact = std::slice::from_raw_parts_mut(self.bits, header_len);
        for (i, pixel) in compact.iter_mut().enumerate() {
            let x = ((i as i32 % self.width) as f64 + 0.5) / self.scale
                - (480 - PILL_WIDTH) as f64 / 2.;
            let y = ((i as i32 / self.width) as f64 + 0.5) / self.scale;
            *pixel = pill_pixel(x, y, self.scale, has_new, color);
        }
        let (assigned, unread) = if has_new { (181, 246) } else { (197, 283) };
        for (left, n) in [(assigned, s.assigned), (unread, s.unread)] {
            self.label(
                &count(n),
                [left, 0, left + 40, PILL_HEIGHT],
                14,
                WHITE,
                DT_LEFT,
            );
        }
        if has_new {
            self.label(&badge, [289, 0, 337, PILL_HEIGHT], 13, GOLD, DT_CENTER);
        }
        GdiFlush();
        self.compact = std::slice::from_raw_parts(self.bits, header_len).to_vec();

        let pixels = std::slice::from_raw_parts_mut(self.bits, self.source.len());
        for (i, pixel) in pixels.iter_mut().enumerate() {
            let x = (i as i32 % self.width) as f64 / self.scale;
            let y = (i as i32 / self.width) as f64 / self.scale;
            let gradient = (12. * (1. - y / MAX_HEIGHT as f64)).round() as u32;
            *pixel = if (x - 28.).abs() + (y - 22.).abs() < 8. {
                AQUA
            } else if (x - 391.).powi(2) + (y - 22.).powi(2) < 11. {
                color
            } else if has_new && ((x - 337.).abs() - 22.).max(0.).hypot(y - 22.) < 11. {
                BADGE
            } else if y < 44. {
                HEADER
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
        self.label("Kanbit", [43, 0, 101, 44], 15, WHITE, DT_LEFT);
        let ranges = if has_new {
            [(102, 207), (207, 300)]
        } else {
            [(106, 238), (238, 368)]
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
            self.label(
                &format!("{badge} New"),
                [304, 0, 370, 44],
                12,
                GOLD,
                DT_CENTER,
            );
        }
        self.label(status, [401, 0, 464, 44], 13, color, DT_LEFT);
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
        self.compose(width, height, reveal, glow);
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
                cy: (self.source.len() / self.width as usize) as i32,
            },
            self.dc,
            &POINT::default(),
            0,
            &blend,
            ULW_ALPHA,
        );
    }

    unsafe fn compose(&mut self, width: i32, height: i32, reveal: u8, glow: u8) {
        let x0 = (self.width - width) / 2;
        let radius = self.px(20).min(height / 2);
        let pixels = std::slice::from_raw_parts_mut(self.bits, self.source.len());
        // Keep the HWND and text at fixed physical coordinates. Transparent
        // pixels outside the animated outline pass pointer events through.
        pixels.fill(0);
        let header = self.px(44);
        for y in 0..height {
            let start = (y * self.width + x0) as usize;
            let range = start..start + width as usize;
            if y < header {
                let weight = ((reveal as i32 - 110) * 256 / 74).clamp(0, 256) as u32;
                for j in range {
                    pixels[j] = 0xff000000 | mix_rgb(self.compact[j], self.source[j], weight);
                }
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
                            *out = 0xff000000 | mix_rgb(0x131b2b, c, mix);
                        }
                    }
                }
            }
        }
        // Round the top as well when collapsed, easing into the screen edge on hover.
        let top_radius = ((1. - reveal as f64 / 255.) * radius as f64).round() as i32;
        for (r, top) in [(radius, false), (top_radius, true)] {
            for dy in 0..r {
                let y = if top { dy } else { height - 1 - dy };
                let row = (y * self.width + x0) as usize;
                for x in 0..r {
                    let d = ((r - x) as f64 - 0.5).hypot((r - dy) as f64 - 0.5);
                    let a = (255. * (r as f64 + 0.5 - d).clamp(0., 1.)) as u32;
                    for idx in [row + x as usize, row + (width - 1 - x) as usize] {
                        let c = if d > r as f64 - 1. {
                            0x334052
                        } else {
                            pixels[idx]
                        };
                        pixels[idx] = (a << 24)
                            | ((((c >> 16 & 255) * a / 255) << 16) | ((c & 255) * a / 255))
                            | (((c & 0xff00) * a / 255) & 0xff00);
                    }
                }
            }
        }
        if top_radius > 0 {
            let start = (x0 + top_radius) as usize;
            pixels[start..start + (width - 2 * top_radius) as usize].fill(0xff334052);
        }
        let start = ((height - 1) * self.width + x0 + radius) as usize;
        pixels[start..start + (width - 2 * radius) as usize].fill(0xff334052);
        if glow > 0 {
            let accent = 0xff473922 + (glow as u32) * 0x020100;
            for y in self.px(11)..self.px(33) {
                for x in self.px(289)..self.px(370) {
                    let p = &mut pixels[(y * self.width + x) as usize];
                    if *p == 0xff443723 {
                        *p = accent;
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compact_and_expanded_frames() {
        unsafe {
            for scale in [1., 1.25, 1.5, 2.] {
                let mut surface = Surface::new(scale).unwrap();
                for (new_count, sync) in [
                    (0, Sync::Idle),
                    (4, Sync::Syncing),
                    (100, Sync::Warning),
                    (1, Sync::Error),
                ] {
                    let summary = Summary {
                        assigned: if new_count == 100 { 1000 } else { 13 },
                        unread: if new_count == 100 { 1000 } else { 0 },
                        new_count,
                        sync,
                        ..Default::default()
                    };
                    surface.paint(&summary, 0);
                    for reveal in [0, 128, 255] {
                        let (w, h) = dimensions(scale, reveal as f64 / 255., 0);
                        surface.compose(w, h, reveal, 0);
                        let pixels = std::slice::from_raw_parts(surface.bits, surface.source.len());
                        let center = surface.width as usize / 2;
                        assert_eq!(pixels[center] >> 24, 255);
                        assert_eq!(pixels[(h * surface.width) as usize + center], 0);
                        if reveal == 0 {
                            assert_eq!(pixels[center - w as usize / 2], 0);
                            let badge = pixels.contains(&(BADGE | 0xff000000));
                            assert_eq!(badge, new_count > 0);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn relative_times_and_large_counts() {
        assert_eq!(age(0, 100), "just now");
        assert_eq!(age(120000, 0), "2m ago");
        assert_eq!(age(7200000, 0), "2h ago");
        assert_eq!(count(1234), "999+");
    }
}
