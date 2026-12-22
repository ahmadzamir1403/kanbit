//! One main-window subclass. All HWND access, including the peek, stays on
//! the window thread. Take the state out during calls that re-enter Win32.
use super::{Ordering, ENABLED};
use std::{cell::Cell, mem::size_of, ptr::null_mut, time::Instant};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::{Dwm::*, Gdi::*},
    UI::{Shell::*, WindowsAndMessaging::*},
};

mod morph;
mod peek;
use morph::Morph;
use peek::Peek;
use std::sync::{atomic::AtomicBool, Arc};

const FRAME: u32 = WM_APP + 0x4b2;

// Wait for the compositor off the UI thread. At most one frame can be queued.
// Dropping the last UI reference stops the worker when the animation settles.
#[derive(Default)]
struct Frames {
    queued: AtomicBool,
}

fn animate(hwnd: HWND) -> Arc<Frames> {
    let frames = Arc::new(Frames::default());
    let weak = Arc::downgrade(&frames);
    let target = hwnd as usize;
    let _ = std::thread::Builder::new()
        .name("dock-frames".into())
        .spawn(move || {
            while weak.strong_count() > 0 {
                let start = Instant::now();
                if unsafe { DwmFlush() } < 0 || start.elapsed().as_millis() < 2 {
                    std::thread::sleep(std::time::Duration::from_millis(8));
                }
                let Some(frames) = weak.upgrade() else { break };
                if !frames.queued.swap(true, Ordering::Relaxed) {
                    unsafe {
                        if PostMessageW(target as HWND, FRAME, 0, 0) == 0 {
                            frames.queued.store(false, Ordering::Relaxed);
                        }
                    }
                }
            }
        });
    frames
}

const TIMER: usize = 0x4b424954;
const RESTORE: u32 = WM_APP + 0x4b1;
thread_local! { static DOCK: Cell<Option<Dock>> = const { Cell::new(None) }; }

#[derive(PartialEq)]
enum Phase {
    Up,
    Parked,
    Down,
}

struct Dock {
    hwnd: HWND,
    phase: Phase,
    since: Instant,
    rect: RECT,
    monitor: MONITORINFO,
    placement: WINDOWPLACEMENT,
    peek: Peek,
    frames: Option<Arc<Frames>>,
    last_frame: Instant,
    morph: Option<Morph>,
}

static APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

pub fn install(window: &tauri::WebviewWindow, app: tauri::AppHandle) -> tauri::Result<()> {
    let hwnd = window.hwnd()?.0;
    let _ = APP.set(app);
    install_handler(hwnd);
    Ok(())
}

fn install_handler(hwnd: HWND) {
    unsafe {
        if SetWindowSubclass(hwnd, Some(procedure), TIMER, 0) == 0 {
            tracing::warn!("Could not install top edge minimize handler");
        }
    }
}

fn center(r: RECT) -> i32 {
    r.left + (r.right - r.left) / 2
}

fn covers(r: RECT, screen: RECT) -> bool {
    r.left <= screen.left
        && r.right >= screen.right
        && r.top <= screen.top
        && r.bottom >= screen.bottom
}

unsafe fn fullscreen(screen: RECT) -> bool {
    let mut state = 0;
    if SHQueryUserNotificationState(&mut state) >= 0 && state == QUNS_RUNNING_D3D_FULL_SCREEN {
        return true;
    }
    let fg = GetForegroundWindow();
    if fg.is_null() || fg == GetDesktopWindow() || fg == GetShellWindow() {
        return false;
    }
    let mut class = [0u16; 64];
    let len = GetClassNameW(fg, class.as_mut_ptr(), 64);
    if IsZoomed(fg) != 0
        || matches!(
            String::from_utf16_lossy(&class[..len as usize]).as_str(),
            "WorkerW" | "Progman"
        )
    {
        return false;
    }
    let mut rect = RECT::default();
    GetWindowRect(fg, &mut rect) != 0 && covers(rect, screen)
}

fn fit(r: RECT, work: RECT) -> RECT {
    let w = (r.right - r.left).min(work.right - work.left);
    let h = (r.bottom - r.top).min(work.bottom - work.top);
    let left = r.left.clamp(work.left, work.right - w);
    let top = r.top.clamp(work.top, work.bottom - h);
    RECT {
        left,
        top,
        right: left + w,
        bottom: top + h,
    }
}

fn offset(elapsed: f64, down: bool) -> f64 {
    let duration = if down { 0.32 } else { 0.36 };
    let t = (elapsed / duration).clamp(0., 1.);
    let eased = t * t * (3. - 2. * t);
    if down {
        1. - eased
    } else {
        eased
    }
}

unsafe fn monitor(rect: &RECT) -> Option<MONITORINFO> {
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as _,
        ..Default::default()
    };
    (GetMonitorInfoW(MonitorFromRect(rect, MONITOR_DEFAULTTONEAREST), &mut info) != 0)
        .then_some(info)
}

unsafe fn transitions(hwnd: HWND, disabled: i32) {
    DwmSetWindowAttribute(
        hwnd,
        DWMWA_TRANSITIONS_FORCEDISABLED as _,
        (&disabled as *const i32).cast(),
        4,
    );
}

impl Drop for Dock {
    fn drop(&mut self) {
        unsafe {
            KillTimer(self.hwnd, TIMER);
            transitions(self.hwnd, 0);
        }
    }
}
impl Dock {
    unsafe fn start(hwnd: HWND) -> Option<Self> {
        let mut rect = RECT::default();
        let mut placement = WINDOWPLACEMENT {
            length: size_of::<WINDOWPLACEMENT>() as _,
            ..Default::default()
        };
        if GetWindowRect(hwnd, &mut rect) == 0 || GetWindowPlacement(hwnd, &mut placement) == 0 {
            return None;
        }
        let monitor = monitor(&rect)?;
        if SetTimer(hwnd, TIMER, 50, None) == 0 {
            return None;
        }
        let peek = Peek::default();
        let Some(morph) = Morph::new(hwnd, rect, peek.bounds(hwnd, monitor.rcMonitor), 0.) else {
            KillTimer(hwnd, TIMER);
            return None;
        };
        transitions(hwnd, 1);
        Some(Self {
            hwnd,
            rect,
            placement,
            monitor,
            phase: Phase::Up,
            since: Instant::now(),
            peek,
            frames: Some(animate(hwnd)),
            last_frame: Instant::now(),
            morph: Some(morph),
        })
    }

    unsafe fn restore(&mut self, hwnd: HWND) {
        let target = self
            .peek
            .bounds(hwnd, monitor(&self.rect).unwrap_or(self.monitor).rcMonitor);

        self.peek.hide();
        if IsIconic(hwnd) != 0 {
            ShowWindow(hwnd, SW_RESTORE);
        }
        if let Some(current) = monitor(&self.rect) {
            let old = self.monitor.rcWork;
            let new = current.rcWork;
            if (old.left, old.top, old.right, old.bottom)
                != (new.left, new.top, new.right, new.bottom)
            {
                if self.placement.showCmd == SW_SHOWMAXIMIZED as u32 {
                    ShowWindow(hwnd, SW_MAXIMIZE);
                    GetWindowRect(hwnd, &mut self.rect);
                    GetWindowPlacement(hwnd, &mut self.placement);
                } else {
                    self.rect = fit(self.rect, new);
                    let r = self.rect;
                    SetWindowPos(
                        hwnd,
                        null_mut(),
                        r.left,
                        r.top,
                        r.right - r.left,
                        r.bottom - r.top,
                        SWP_NOACTIVATE | SWP_NOZORDER,
                    );
                    GetWindowPlacement(hwnd, &mut self.placement);
                }
                self.monitor = current;
            }
        }
        self.morph = Morph::new(hwnd, self.rect, target, 1.);
        self.phase = Phase::Down;
        self.frames = Some(animate(hwnd));
        SetForegroundWindow(hwnd);
        self.since = Instant::now();
        if SetTimer(hwnd, TIMER, 50, None) == 0 {
            self.morph = None;
            self.frames = None;
            SetWindowPlacement(hwnd, &self.placement);
        }
    }

    unsafe fn tick(&mut self, hwnd: HWND) -> bool {
        let elapsed = self.since.elapsed().as_secs_f64();
        if self.phase == Phase::Parked {
            if IsIconic(hwnd) == 0 {
                self.restore(hwnd);
                return self.morph.is_some();
            } else {
                let screen = monitor(&self.rect).unwrap_or(self.monitor).rcMonitor;
                let moving = self.peek.update(hwnd, screen, elapsed);
                // A slower timer is enough for a stationary minimized window.
                if self.frames.is_some() != moving {
                    SetTimer(hwnd, TIMER, if moving { 50 } else { 120 }, None);
                }
                if moving {
                    self.frames.get_or_insert_with(|| animate(hwnd));
                } else {
                    self.frames = None;
                }
            }
            return true;
        }
        let t = offset(elapsed, self.phase == Phase::Down);
        if let Some(morph) = &self.morph {
            morph.frame(t);
        }
        if self.phase == Phase::Up && t >= 1. {
            ShowWindow(hwnd, SW_MINIMIZE);
            self.phase = Phase::Parked;
            self.since = Instant::now();
            self.peek.update(hwnd, self.monitor.rcMonitor, 0.);
            self.morph = None;
        } else if self.phase == Phase::Down && t <= 0. {
            KillTimer(hwnd, TIMER);
            SetWindowPlacement(hwnd, &self.placement);
            self.morph = None;
            transitions(hwnd, 0);
            return false;
        }
        true
    }
}

unsafe extern "system" fn procedure(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
    _: usize,
    _: usize,
) -> LRESULT {
    std::panic::catch_unwind(|| {
        let minimize = msg == WM_SYSCOMMAND && w & 0xfff0 == SC_MINIMIZE as usize;
        let restore = msg == RESTORE || (msg == WM_SYSCOMMAND && w & 0xfff0 == SC_RESTORE as usize);
        let timer = (msg == WM_TIMER && w == TIMER) || msg == FRAME;
        if msg == WM_NCDESTROY {
            KillTimer(hwnd, TIMER);
            DOCK.take();
            RemoveWindowSubclass(hwnd, Some(procedure), TIMER);
        } else if minimize || restore || timer {
            if let Some(mut dock) = DOCK.take() {
                let mut keep = true;
                if timer {
                    if msg == FRAME {
                        dock.last_frame = Instant::now();
                    }
                    if let Some(frames) = &dock.frames {
                        frames.queued.store(false, Ordering::Relaxed);
                    }
                    // Use the timer only for idle polling or a stalled compositor.
                    if msg == FRAME
                        || dock.frames.is_none()
                        || dock.last_frame.elapsed().as_millis() >= 48
                    {
                        keep = dock.tick(hwnd);
                    }
                } else if restore && dock.phase != Phase::Down {
                    if msg == RESTORE {
                        if let (Some(app), Some(id)) = (APP.get(), dock.peek.issue_at(l)) {
                            use tauri::Emitter;
                            let _ = app.emit("dock:open", id);
                        }
                    }
                    dock.restore(hwnd);
                    keep = dock.morph.is_some();
                } else if minimize && dock.phase == Phase::Down {
                    keep = false;
                    ShowWindow(hwnd, SW_MINIMIZE);
                }
                if keep && IsWindow(hwnd) != 0 {
                    DOCK.set(Some(dock));
                }
                return 0;
            } else if minimize && ENABLED.load(Ordering::Relaxed) && IsIconic(hwnd) == 0 {
                if let Some(dock) = Dock::start(hwnd) {
                    DOCK.set(Some(dock));
                    return 0;
                }
            }
        }
        DefSubclassProc(hwnd, msg, w, l)
    })
    .unwrap_or_else(|_| DefSubclassProc(hwnd, msg, w, l))
}

#[cfg(test)]
mod tests {
    use super::*;
    const SCREEN: RECT = RECT {
        left: -1920,
        top: -1080,
        right: 0,
        bottom: 0,
    };
    #[test]
    fn fullscreen_must_cover_entire_monitor() {
        assert!(covers(SCREEN, SCREEN));
        assert!(!covers(
            RECT {
                bottom: -40,
                ..SCREEN
            },
            SCREEN
        ));
    }
    #[test]
    fn clamps_after_display_removal() {
        let r = fit(
            RECT {
                left: 20,
                top: 30,
                right: 520,
                bottom: 330,
            },
            SCREEN,
        );
        assert_eq!((r.left, r.top, r.right, r.bottom), (-500, -300, 0, 0));
    }
    #[test]
    fn slide_endpoints() {
        assert_eq!((offset(0., false), offset(0.36, false)), (0., 1.));
        assert_eq!((offset(0., true), offset(0.32, true)), (1., 0.));
    }

    #[test]
    #[ignore = "creates a temporary native window on the interactive desktop"]
    fn native_round_trip() {
        unsafe {
            let hwnd = CreateWindowExW(
                WS_EX_TOOLWINDOW,
                windows_sys::core::w!("STATIC"),
                windows_sys::core::w!("Kanbit dock test"),
                WS_OVERLAPPEDWINDOW,
                100,
                100,
                540,
                480,
                null_mut(),
                null_mut(),
                null_mut(),
                std::ptr::null(),
            );
            assert!(!hwnd.is_null());
            install_handler(hwnd);
            for mode in [SW_SHOWNOACTIVATE, SW_SHOWNORMAL, SW_MAXIMIZE] {
                ShowWindow(hwnd, mode);
                let mut before = RECT::default();
                GetWindowRect(hwnd, &mut before);
                SendMessageW(hwnd, WM_SYSCOMMAND, SC_MINIMIZE as _, 0);
                let pump = |ms| {
                    let start = Instant::now();
                    while start.elapsed().as_millis() < ms {
                        let mut msg = MSG::default();
                        while PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
                            DispatchMessageW(&msg);
                        }
                        std::thread::sleep(std::time::Duration::from_millis(5));
                    }
                };
                pump(580);
                assert_ne!(IsIconic(hwnd), 0);
                let mut dock = DOCK.take().unwrap();
                assert!(dock.phase == Phase::Parked);
                if mode == SW_SHOWNORMAL {
                    dock.peek.test_click(hwnd, dock.monitor.rcMonitor);
                }
                DOCK.set(Some(dock));
                if mode == SW_MAXIMIZE {
                    ShowWindow(hwnd, SW_RESTORE);
                } else if mode == SW_SHOWNOACTIVATE {
                    SendMessageW(hwnd, WM_SYSCOMMAND, SC_RESTORE as _, 0);
                }
                pump(540);
                assert!(DOCK.take().is_none());
                assert_eq!(IsIconic(hwnd), 0);
                assert_eq!(IsZoomed(hwnd) != 0, mode == SW_MAXIMIZE);
                let mut after = RECT::default();
                GetWindowRect(hwnd, &mut after);
                let coords = |r: RECT| (r.left, r.top, r.right, r.bottom);
                assert_eq!(coords(before), coords(after));
            }
            DestroyWindow(hwnd);
        }
    }
}
