# Product

**Retro Videophone Resurrection** is a Halloween-themed, peer-to-peer videophone that recreates the CU-SeeMe experience in the browser.

- Two callers connect directly over WebRTC (v1 is two-party only; group conferencing is out of scope but extension points are left).
- A small Python server brokers signaling (SDP/ICE, presence) and hosts a Restoration Proxy.
- Authentic retro video (grayscale 4-bit or 24-bit color) and LPC-10 voice are never delayed.
- An AI "restored" view is produced from sampled frames and short audio clips by a hosted provider. It lags the authentic view and falls back to the authentic signal when it exceeds the latency budget (default 3s, configurable).
- The browser never calls the AI provider directly. Provider keys live only on the server.
- Features: video/audio/talk/local windows, picture adjust, transmission control, caller ID, Phone Book (IndexedDB), Excalidraw-based shared whiteboard.
- Deployment: frontend on Vercel (static), server as a container on Fly.io or Render (WebSockets need a long-running host).

Source of truth for requirements, design, and tasks: `.kiro/specs/retro-videophone-resurrection/`.
