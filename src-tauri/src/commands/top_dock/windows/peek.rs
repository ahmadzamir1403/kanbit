use super::super::{Summary, Sync, SUMMARY};
use super::*;
use windows_sys::{core::w, Win32::UI::HiDpi::GetDpiForWindow};
mod render;
use render::Surface;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetCapture, ReleaseCapture, SetCapture};

const HOVER_SECONDS: f64 = 0.28;
const EXIT_GRACE_SECONDS: f64 = 0.045;

#[derive(Default)]
pub(super) struct Peek {
    window: HWND,
    surface: Option<Surface>,
    summary: Option<Arc<Summary>>,
    origin: (i32, i32),
    minute: i64,
    last: f64,
    progress: f64,
    expanded: bool,
    outside_since: Option<f64>,
    glow_until: f64,
    alert_remaining: f64,
    frame: Option<(i32, i32, u8, u8)>,
}

impl Drop for Peek {
    fn drop(&mut self) {
        if !self.window.is_null() {
            unsafe {
                DestroyWindow(self.window);
            }
        }
    }
}

unsafe extern "system" fn handler(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
    _: usize,
    main: usize,
) -> LRESULT {
    if msg == WM_NCDESTROY {
        RemoveWindowSubclass(hwnd, Some(handler), TIMER);
    }
    std::panic::catch_unwind(|| match msg {
        WM_NCHITTEST => HTCLIENT as LRESULT,
        WM_SETCURSOR => {
            SetCursor(LoadCursorW(null_mut(), IDC_HAND));
            1
        }
        WM_LBUTTONDOWN => {
            SetCapture(hwnd);
            0
        }
        WM_LBUTTONUP if GetCapture() == hwnd => {
            ReleaseCapture();
            let mut bounds = RECT::default();
            GetClientRect(hwnd, &mut bounds);
            if !(0..bounds.right).contains(&(l as i16 as i32))
                || !(0..bounds.bottom).contains(&((l >> 16) as i16 as i32))
            {
                return 0;
            }
            PostMessageW(main as HWND, RESTORE, 0, l);
            0
        }
        _ => DefSubclassProc(hwnd, msg, w, l),
    })
    .unwrap_or_else(|_| DefSubclassProc(hwnd, msg, w, l))
}

const PILL_WIDTH: i32 = 272;
const PILL_HEIGHT: i32 = 40;
const MAX_HEIGHT: i32 = 288;
fn dimensions(scale: f64, progress: f64, rows: usize) -> (i32, i32) {
    let p = (progress / 0.82).min(1.);
    let t = p * p * (3. - 2. * p);
    let height = 96. + 64. * rows.min(3) as f64;
    (
        ((PILL_WIDTH as f64 + (480 - PILL_WIDTH) as f64 * t) * scale).round() as i32,
        ((PILL_HEIGHT as f64 + (height - PILL_HEIGHT as f64) * t) * scale).round() as i32,
    )
}

impl Peek {
    pub(super) fn issue_at(&self, l: LPARAM) -> Option<String> {
        let scale = self.surface.as_ref()?.scale;
        let x = (l as i16 as f64 / scale) as i32;
        let y = ((l >> 16) as i16 as f64 / scale) as i32;
        if self.progress < 0.82 || !(16..464).contains(&x) || y < 88 || (y - 88) % 64 >= 56 {
            return None;
        }
        self.summary
            .as_ref()?
            .rows
            .get(((y - 88) / 64) as usize)
            .map(|row| row.id.clone())
    }

    pub(super) unsafe fn bounds(&self, main: HWND, screen: RECT) -> RECT {
        let scale = (GetDpiForWindow(if self.window.is_null() || self.frame.is_none() {
            main
        } else {
            self.window
        }) as f64
            / 96.)
            .clamp(1., 5.)
            .min((screen.right - screen.left) as f64 / 480.);
        let (width, height) = self
            .frame
            .map(|(w, h, _, _)| (w, h))
            .unwrap_or_else(|| dimensions(scale, 0., 0));
        let left = center(screen) - width / 2;
        RECT {
            left,
            top: screen.top,
            right: left + width,
            bottom: screen.top + height,
        }
    }

    pub(super) unsafe fn hide(&mut self) {
        if self.frame.take().is_some() {
            ShowWindow(self.window, SW_HIDE);
        }
        self.expanded = false;
        self.outside_since = None;
        self.progress = 0.;
    }

    unsafe fn create(&mut self, main: HWND) -> bool {
        self.window = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST,
            w!("STATIC"),
            w!("Kanbit"),
            WS_POPUP,
            0,
            0,
            0,
            0,
            null_mut(),
            null_mut(),
            null_mut(),
            std::ptr::null(),
        );
        if self.window.is_null() {
            return false;
        }
        if SetWindowSubclass(self.window, Some(handler), TIMER, main as usize) == 0 {
            DestroyWindow(self.window);
            self.window = null_mut();
            return false;
        }
        true
    }

    pub(super) unsafe fn update(&mut self, main: HWND, screen: RECT, elapsed: f64) -> bool {
        let mut p = POINT::default();
        if fullscreen(screen) || GetCursorPos(&mut p) == 0 || !ENABLED.load(Ordering::Relaxed) {
            self.hide();
            self.alert_remaining = 0.;
            return false;
        }
        let summary = SUMMARY
            .lock()
            .ok()
            .and_then(|value| value.clone())
            .unwrap_or_default();
        self.update_at(main, screen, elapsed, p, summary)
    }

    unsafe fn update_at(
        &mut self,
        main: HWND,
        screen: RECT,
        elapsed: f64,
        p: POINT,
        summary: impl Into<Arc<Summary>>,
    ) -> bool {
        if self.window.is_null() && !self.create(main) {
            return false;
        }
        let scale = (GetDpiForWindow(if self.window.is_null() || self.frame.is_none() {
            main
        } else {
            self.window
        }) as f64
            / 96.)
            .clamp(1., 5.)
            .min((screen.right - screen.left) as f64 / 480.);
        if self.surface.as_ref().is_none_or(|s| s.scale != scale) {
            self.surface = Surface::new(scale);
            self.summary = None;
        }
        let Some(surface) = self.surface.as_mut() else {
            return false;
        };
        let now = chrono::Utc::now().timestamp_millis();
        let minute = now / 60000;
        let summary = summary.into();
        let rows = summary.rows.len();
        let moved = self.origin != (screen.left, screen.top);
        self.origin = (screen.left, screen.top);
        let dirty = moved || self.summary.as_ref() != Some(&summary) || self.minute != minute;
        if dirty {
            if let Some(old) = &self.summary {
                if old.account != summary.account || summary.new_count == 0 {
                    self.alert_remaining = 0.;
                    self.glow_until = 0.;
                } else if old.sequence != summary.sequence {
                    self.alert_remaining = 5.;
                    self.glow_until = elapsed + 0.75;
                }
            }
            surface.paint(&summary, now);
            self.summary = Some(summary);
            self.minute = minute;
        }
        let delta = (elapsed - self.last).max(0.);
        let dt = delta.min(0.05);
        self.last = elapsed;
        let (w, h) = dimensions(scale, self.progress, rows);
        let margin = if self.expanded {
            (14. * scale) as i32
        } else {
            0
        };
        let inside = (p.x - center(screen)).abs() <= w / 2 + margin
            && (0..h + margin).contains(&(p.y - screen.top));
        if !inside {
            self.alert_remaining = (self.alert_remaining - delta.min(0.1)).max(0.);
        }
        let target = if inside || self.alert_remaining > 0. {
            self.outside_since = None;
            true
        } else if self.expanded {
            elapsed - *self.outside_since.get_or_insert(elapsed) < EXIT_GRACE_SECONDS
        } else {
            false
        };
        // The time before the cursor crossed the edge isn't animation time.
        if target == self.expanded {
            let direction = if target { 1. } else { -1. };
            self.progress =
                (self.progress + direction * dt.min(0.025) / HOVER_SECONDS).clamp(0., 1.);
        }
        self.expanded = target;
        let (width, height) = dimensions(scale, self.progress, rows);
        let reveal = (self.progress * 255.).round() as u8;
        let glow = if rows > 0 && elapsed < self.glow_until {
            (52. * ((self.glow_until - elapsed) * std::f64::consts::PI / 0.75).sin()) as u8
        } else {
            0
        };
        let frame = (width, height, reveal, glow);
        if dirty || self.frame != Some(frame) {
            surface.present(self.window, screen, width, height, reveal, glow);
            if self.frame.is_none() {
                SetWindowPos(
                    self.window,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                );
            }
            self.frame = Some(frame);
        }
        elapsed < self.glow_until || self.progress != if self.expanded { 1. } else { 0. }
    }
}

#[cfg(test)]
impl Peek {
    pub(super) unsafe fn test_click(&mut self, main: HWND, screen: RECT) {
        use super::super::Row;
        let outside = POINT {
            x: screen.left,
            y: screen.bottom - 1,
        };
        let inside = POINT {
            x: center(screen),
            y: screen.top + 15,
        };
        let mut summary = Summary {
            assigned: 12,
            unread: 5,
            ..Default::default()
        };
        self.update_at(main, screen, 1., outside, summary.clone());
        let scale = self.surface.as_ref().unwrap().scale;
        let size = |peek: &Peek| {
            let mut rect = RECT::default();
            GetWindowRect(peek.window, &mut rect);
            let (w, h) = dimensions(scale, 1., 3);
            assert_eq!(
                (
                    rect.left,
                    rect.top,
                    rect.right - rect.left,
                    rect.bottom - rect.top
                ),
                (center(screen) - w / 2, screen.top, w, h)
            );
            let (width, height, _, _) = peek.frame.unwrap();
            (width, height)
        };
        assert_eq!(size(self), dimensions(scale, 0., 0));
        self.update_at(main, screen, 1.05, inside, summary.clone());
        let mut previous = size(self).1;
        for i in 1..=17 {
            self.update_at(main, screen, 1.05 + i as f64 / 60., inside, summary.clone());
            let h = size(self).1;
            assert!(h >= previous && h - previous <= (7. * scale).ceil() as i32);
            previous = h;
        }
        assert_eq!(self.progress, 1.);
        assert_eq!(size(self), dimensions(scale, 1., 0));
        summary.new_count = 3;
        summary.rows = (0..3)
            .map(|i| Row {
                id: i.to_string(),
                reason: "Assigned to you".into(),
                is_new: true,
                title: "Test issue".into(),
                repo: "owner/repo".into(),
                number: 42,
                at: 0,
            })
            .collect();
        self.update_at(main, screen, 1.6, inside, summary.clone());
        assert_eq!(size(self), dimensions(scale, 1., 3));
        for i in 1..=21 {
            self.update_at(main, screen, 1.6 + i as f64 / 60., outside, summary.clone());
        }
        assert_eq!(size(self), dimensions(scale, 0., 3));
        summary.sequence = 1;
        for i in 1..=20 {
            self.update_at(main, screen, 2. + i as f64 / 60., outside, summary.clone());
        }
        assert_eq!(self.progress, 1.);
        assert!(self.alert_remaining > 4.);
        let click = |x: f64, y: f64| ((y * scale) as isize) << 16 | (x * scale) as isize;
        assert_eq!(self.issue_at(click(60., 170.)).as_deref(), Some("1"));
        assert_eq!(self.issue_at(click(60., 20.)), None);
        let remaining = self.alert_remaining;
        self.update_at(main, screen, 2.4, inside, summary.clone());
        assert_eq!(self.alert_remaining, remaining);
        for i in 1..=140 {
            self.update_at(main, screen, 2.4 + i as f64 / 20., outside, summary.clone());
        }
        assert_eq!(self.progress, 0.);
        self.hide();
        assert_eq!(IsWindowVisible(self.window), 0);
        self.update_at(main, screen, 2.4, outside, summary);
        assert_ne!(IsWindowVisible(self.window), 0);
        assert_eq!(
            SendMessageW(self.window, WM_NCHITTEST, 0, 0),
            HTCLIENT as LRESULT
        );
        SendMessageW(self.window, WM_LBUTTONDOWN, 0, 0);
        SendMessageW(self.window, WM_LBUTTONUP, 0, 0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn size_tracks_dpi_and_new_issues() {
        for (scale, size) in [
            (1., (272, 40)),
            (1.25, (340, 50)),
            (1.5, (408, 60)),
            (2., (544, 80)),
        ] {
            assert_eq!(dimensions(scale, 0., 3), size);
            assert_eq!(dimensions(scale, 0., 0), size);
        }
        assert_eq!(dimensions(1.5, 1., 0), (720, 144));
        assert_eq!(dimensions(1.5, 1., 1), (720, 240));
    }
}
