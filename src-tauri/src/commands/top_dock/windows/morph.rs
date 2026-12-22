use super::*;

// Animate a compositor thumbnail in a fixed-size host. Only the thumbnail
// destination and rounded clip change. WebView2 stays at its real dimensions.
pub(super) struct Morph {
    main: HWND,
    host: HWND,
    thumbnail: isize,
    origin: POINT,
    from: RECT,
    to: RECT,
}

fn interpolate(from: RECT, to: RECT, t: f64) -> RECT {
    let lerp = |a: i32, b: i32| a + ((b - a) as f64 * t).round() as i32;
    RECT {
        left: lerp(from.left, to.left),
        right: lerp(from.right, to.right),
        top: lerp(from.top, to.top),
        bottom: lerp(from.bottom, to.bottom),
    }
}

unsafe fn cloak(hwnd: HWND, value: i32) -> bool {
    DwmSetWindowAttribute(hwnd, DWMWA_CLOAK as _, (&value as *const i32).cast(), 4) >= 0
}

// Keep the backdrop close to the dock color as the board fades away.
unsafe extern "system" fn backdrop(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
    _: usize,
    _: usize,
) -> LRESULT {
    if msg == WM_NCDESTROY {
        RemoveWindowSubclass(hwnd, Some(backdrop), TIMER);
    }
    std::panic::catch_unwind(|| {
        if msg == WM_ERASEBKGND {
            return 1;
        }
        if msg == WM_PAINT {
            let mut paint = PAINTSTRUCT::default();
            let dc = BeginPaint(hwnd, &mut paint);
            let brush = CreateSolidBrush(0x301b15);
            FillRect(dc, &paint.rcPaint, brush);
            DeleteObject(brush);
            EndPaint(hwnd, &paint);
            return 0;
        }
        DefSubclassProc(hwnd, msg, w, l)
    })
    .unwrap_or_else(|_| DefSubclassProc(hwnd, msg, w, l))
}

impl Morph {
    pub unsafe fn new(main: HWND, from: RECT, to: RECT, initial: f64) -> Option<Self> {
        let origin = POINT {
            x: from.left.min(to.left),
            y: from.top.min(to.top),
        };
        let host = CreateWindowExW(
            WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
            windows_sys::core::w!("STATIC"),
            std::ptr::null(),
            WS_POPUP | 4, // SS_BLACKRECT
            origin.x,
            origin.y,
            from.right.max(to.right) - origin.x,
            from.bottom.max(to.bottom) - origin.y,
            null_mut(),
            null_mut(),
            null_mut(),
            std::ptr::null(),
        );
        if host.is_null() {
            return None;
        }
        SetWindowSubclass(host, Some(backdrop), TIMER, 0);
        let mut m = Self {
            main,
            host,
            thumbnail: 0,
            origin,
            from,
            to,
        };
        if DwmRegisterThumbnail(host, main, &mut m.thumbnail) < 0 || !m.frame(initial) {
            return None;
        }
        ShowWindow(host, SW_SHOWNOACTIVATE);
        if !cloak(main, 1) {
            return None;
        }
        Some(m)
    }

    pub unsafe fn frame(&self, t: f64) -> bool {
        let mut r = interpolate(self.from, self.to, t);
        OffsetRect(&mut r, -self.origin.x, -self.origin.y);
        let diameter = (14. + t * 0.75 * (self.to.bottom - self.to.top) as f64) as i32;
        let region =
            CreateRoundRectRgn(r.left, r.top, r.right + 1, r.bottom + 1, diameter, diameter);
        if region.is_null() {
            return false;
        }
        if SetWindowRgn(self.host, region, 1) == 0 {
            DeleteObject(region);
            return false;
        }
        // Crop the preview to cover the changing shape without letterboxing.
        let sw = self.from.right - self.from.left;
        let sh = self.from.bottom - self.from.top;
        let aspect = (r.right - r.left) as f64 / (r.bottom - r.top).max(1) as f64;
        let width = sw.min((sh as f64 * aspect).round() as i32);
        let height = sh.min((sw as f64 / aspect).round() as i32);
        let left = (sw - width) / 2;
        let top = (sh - height) / 2;
        let props = DWM_THUMBNAIL_PROPERTIES {
            rcSource: RECT {
                left,
                top,
                right: left + width,
                bottom: top + height,
            },
            dwFlags: DWM_TNP_RECTSOURCE
                | DWM_TNP_VISIBLE
                | DWM_TNP_RECTDESTINATION
                | DWM_TNP_OPACITY,
            fVisible: 1,
            rcDestination: r,
            opacity: (255. * ((1. - t) / 0.38).clamp(0., 1.)) as u8,
            ..Default::default()
        };
        DwmUpdateThumbnailProperties(self.thumbnail, &props) >= 0
    }
}

impl Drop for Morph {
    fn drop(&mut self) {
        unsafe {
            cloak(self.main, 0);
            if self.thumbnail != 0 {
                DwmUnregisterThumbnail(self.thumbnail);
            }
            DestroyWindow(self.host);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shrinks_both_axes_to_exact_pill_bounds() {
        let window = RECT {
            left: -1800,
            top: 200,
            right: -600,
            bottom: 1000,
        };
        let pill = RECT {
            left: -1156,
            top: 0,
            right: -764,
            bottom: 44,
        };
        for (t, w, h) in [(0., 1200, 800), (0.5, 796, 422), (1., 392, 44)] {
            let r = interpolate(window, pill, t);
            assert_eq!((r.right - r.left, r.bottom - r.top), (w, h));
        }
    }
}
