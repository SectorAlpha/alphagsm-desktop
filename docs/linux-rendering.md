# Linux rendering

AlphaGSM disables WebKit's DMA-BUF renderer by default on Linux, before GTK starts.
On an affected NVIDIA system this renderer exhausted the WebKit process's file
limit, leaving the window open with a grey area and unresponsive controls.
The observed process held 1,016 descriptors against a soft limit of 1,024, with
NVIDIA DRM sync-file creation failures in the kernel log.

This setting leaves SSH operations and server processes unchanged. Users can
explicitly set `WEBKIT_DISABLE_DMABUF_RENDERER=0` before launch to test the
DMA-BUF renderer. The Linux package GUI test relies on the application's default
instead of supplying the workaround itself.

For older preview binaries, export `WEBKIT_DISABLE_DMABUF_RENDERER=1` in the
launcher before starting `alphagsm-desktop`. Existing processes must be restarted
for the setting to take effect.
