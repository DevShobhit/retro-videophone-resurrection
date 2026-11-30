# Requirements Document

## Introduction

Retro Videophone Resurrection is a peer-to-peer videophone application that recreates the CU-SeeMe user experience with a Halloween theme. Two callers connect directly over WebRTC after a small signaling server brokers the session. Video is transmitted in an authentic retro form (grayscale 4-bit or 24-bit color, LPC-10 voice). The authentic video and audio are never delayed.

A hosted AI inference provider produces an enhanced "restored" view. The browser never calls the provider directly. Instead, the browser calls a thin Restoration_Proxy on the Python server, which holds the provider API keys and calls the provider through a model- and platform-agnostic Restoration_Adapter. The Restoration_Adapter is built on the langchain-core Runnable abstraction, is selected by configuration, and can fail over to a second provider. Hosted inference takes seconds per request, so restoration operates on sampled frames and short audio clips, and the restored view is a delayed view that lags the authentic view. The Latency_Budget is a configuration value that defaults to 3 seconds. The system falls back to the authentic signal when restoration exceeds the Latency_Budget or is unavailable, and displays the current lag of the restored view to the caller.

The implementation uses TypeScript for the browser and Python for the server and evaluation tooling:

- The frontend is TypeScript. It uses React and Vite, renders video on Canvas (using WebCodecs where available), and processes audio with a Web Audio AudioWorklet. LPC-10 is implemented in TypeScript, optionally accelerated with WASM. The interface is built from established component libraries (Tailwind CSS and shadcn/ui) with a custom CU-SeeMe skin, and the Whiteboard is built on the Excalidraw library.
- The Signaling_Server and Restoration_Proxy run as one Python FastAPI application served by uvicorn. Request, response, and signaling message models are pydantic models, and the application publishes an OpenAPI schema.
- The Evaluation_Harness is Python tooling that computes PSNR and SSIM with scikit-image.
- The browser consumes typed API contracts (Contract_Artifacts) generated from the Python models, and CI verifies that the generated files are current.
- Phone_Book data is stored in IndexedDB through the `idb` library. Window layout and preferences are stored in localStorage.
- Browser-side tests use Vitest and fast-check. Server-side and evaluation tests use pytest and Hypothesis. Property-based tests run at least 100 iterations each, and a Playwright smoke test covers a complete two-browser call against a running uvicorn server.
- The restoration provider layer uses the `langchain-core` package for its Runnable abstraction, retry, and fallback composition. The provider calls are written in this project with aiohttp, because LangChain provider integrations are built for text and chat models. LangChain tracing and telemetry are disabled, so frame and audio content is never sent to any service other than the configured Restoration_Provider.
- Every direct third-party package, from npm or PyPI, must satisfy the dependency policy in Requirement 27: a recent release, not deprecated, and checked automatically in CI. Transitive packages of the Python project that fail the age rule are reported as warnings.
- The frontend is deployed as a static site on Vercel. The Signaling_Server and Restoration_Proxy are deployed as a Python container on a long-running host (Fly.io or Render) because WebSockets require persistent connections.

Version 1 supports two-party calls. Reflector-style group conferencing (up to 8 windows) is out of scope for v1, and the design leaves extension points for it. Structured Pseudocode is used in the design document only to describe algorithms.

## Glossary

- **Videophone_App**: The browser client application, built with React and Vite, that provides all caller-facing windows and controls.
- **Signaling_Server**: The server component, running inside the Python FastAPI application, that exchanges WebRTC session descriptions and ICE candidates between peers and maintains presence for caller identification.
- **Peer_Connection**: The direct WebRTC connection between two Videophone_App instances that carries video, audio, and chat data.
- **STUN_Server**: A server that helps peers discover their public network addresses, defaulting to the public Google STUN server.
- **TURN_Server**: An optional relay server (Metered or Twilio) used when a direct Peer_Connection cannot be established, configured through environment variables.
- **Session**: One call between two callers, from signaling setup until teardown.
- **Video_Window**: The window that displays the remote caller's video.
- **Audio_Window**: The window that displays audio level and mute controls.
- **Talk_Window**: The window that provides public and private text chat.
- **Local_Window**: The window that displays the local camera preview and provides control of the local video source.
- **Picture_Adjust_Panel**: The control panel for brightness, contrast, and color settings of the displayed video.
- **Transmission_Control**: The control panel that sets outgoing frame rate and bitrate.
- **Caller_ID_Alert**: The incoming-call notification that shows the caller's identity.
- **Phone_Book**: The persistent list of saved contacts, stored in IndexedDB.
- **Whiteboard**: The shared drawing surface, built on the Excalidraw library, synchronized between the two callers.
- **Whiteboard_Element**: One drawable object on the Whiteboard (a stroke, shape, or text) that carries an identifier, a version number, a version nonce, and a deleted flag.
- **LPC10_Vocoder**: The TypeScript component that encodes and decodes voice using the LPC-10 linear predictive coding algorithm.
- **Color_Mode**: The video color depth, either Grayscale_4bit or Color_24bit.
- **Compression_Profile**: The video compression setting, either Standard or High_Res.
- **Authentic_Signal**: The video and audio as captured, encoded per the selected Color_Mode and Compression_Profile, and received without AI enhancement. The Authentic_Signal is never delayed by restoration.
- **Restored_Signal**: The video and audio produced by applying AI restoration to sampled frames and audio clips of the Authentic_Signal. The Restored_Signal lags the Authentic_Signal.
- **Restoration_Provider**: The hosted inference service (Replicate or Hugging Face Inference Endpoints) that runs the restoration models.
- **Restoration_Proxy**: The thin service in the Python FastAPI application that receives restoration requests from the Videophone_App, holds the Restoration_Provider API keys, and calls the Restoration_Provider.
- **Restoration_Adapter**: The model- and platform-agnostic contract through which the Restoration_Proxy calls the Restoration_Provider. The Restoration_Adapter is a LangChain_Core Runnable that accepts a Restoration_Request and returns a Restoration_Result, so the provider and model can be replaced through configuration. The Videophone_App calls the Restoration_Proxy using the same restoration operations.
- **LangChain_Core**: The `langchain-core` PyPI package. It is the only LangChain package that the Project_Repository depends on directly.
- **Restoration_Request**: The typed value passed to the Restoration_Adapter. It carries the kind (frame or audio), the media bytes, the content type, and the deadline derived from the Latency_Budget.
- **Restoration_Result**: The typed value returned by the Restoration_Adapter. It carries the same kind as the Restoration_Request, the restored media bytes, the content type, and the provider and model identifiers that produced it.
- **Provider_Chain**: The ordered list of Restoration_Providers in the Restoration_Config: one primary Restoration_Provider followed by zero or more fallback Restoration_Providers.
- **Tracing**: Any LangChain_Core or LangSmith facility that records the inputs or outputs of a Restoration_Adapter invocation or sends them to a service other than the Restoration_Provider.
- **Transitive_Dependency**: A package that is installed only because a direct dependency requires it.
- **Restoration_Config**: The set of configuration and environment values that specify the Provider_Chain, the video model identifier, the audio model identifier, model parameters, endpoints, API keys, the maximum attempts per provider, the maximum concurrent provider calls, the Latency_Budget, the Sampling_Rate, and the Rate_Limit.
- **Latency_Budget**: The maximum time allowed from submitting a sampled frame or audio clip for restoration to receiving the restored result. The Latency_Budget is a configuration value that defaults to 3000 ms and accepts values from 500 ms to 30000 ms.
- **Sampling_Rate**: The number of Authentic_Signal frames per second submitted for restoration. The Sampling_Rate is a configuration value that defaults to 1 frame per second and accepts values from 0.5 to 2 frames per second.
- **Audio_Clip**: A contiguous segment of Authentic_Signal audio, 2 seconds long by default, submitted for speech enhancement.
- **Rate_Limit**: The configurable maximum number of restoration requests per minute that the Restoration_Proxy accepts per Session. The Rate_Limit defaults to 120 requests per minute.
- **Restoration_Lag**: The elapsed time between the capture time of the source frame of the currently displayed Restored_Signal frame and the current time.
- **View_Mode**: The display selection among Authentic_Only, Restored_Only, and Side_By_Side.
- **Halloween_Theme**: The optional color palette of orange, purple, and green on near-black that the caller selects with the theme toggle. The Halloween_Theme uses the same layout, window chrome, and fonts as the Classic_Theme and changes color tokens only.
- **Classic_Theme**: The default color palette, a gray 1990s Macintosh System 7 look measured from the UI_Reference_Images.
- **Active_Theme**: The theme, Classic_Theme or Halloween_Theme, that the caller has selected. The Classic_Theme is the default.
- **UI_Reference_Images**: The local, uncommitted screenshots of the original Macintosh and Windows CU-SeeMe in `docs/ui-reference/`, used to measure layout and chrome.
- **Desktop**: The checkerboard-covered area that fills the browser viewport in normal CSS pixels, with the Menu_Bar at its top. The Desktop has no application zoom and no integer scaling. The Desktop_Area is the part of the Desktop below the Menu_Bar.
- **Desktop_Area**: The part of the Desktop below the Menu_Bar, which bounds the movement and resizing of every Mac_Window.
- **Demo_Mode**: The optional mode, off by default, in which the Videophone_App shows clearly fictional Demo_Data and makes no network requests.
- **Demo_Clip**: A 20 second public-domain or CC0-1.0 video clip with audio from the curated dataset, converted offline by the Demo_Prepare_Script to WebM (VP9 and Opus) at 320x240 and listed in the Clips_Index.
- **Demo_Prepare_Script**: The command `pnpm demo:prepare`, a script under `scripts/` that converts the curated clips with the local ffmpeg into the Demo_Clip files and writes the Clips_Index, without using the network.
- **Clips_Index**: The file `apps/web/public/demo/clips.json` that lists, for each Demo_Clip, the id, title, file, license, attribution_text, source_url, and duration.
- **Demo_Data**: The clearly fictional participants, status statistics, chat messages, Phone_Book entries, animated test-pattern video, and simulated restored view with simulated lag and fallback that the Videophone_App supplies in Demo_Mode.
- **Connect_Dialog**: The modal Mac dialog, opened from File > Connect..., that asks for the peer identifier of the other caller.
- **Mac_Window**: A window with System 7-style chrome: a 1 px outline, a pinstriped title bar, a close box at the left, a zoom box at the right, and a grow box at the lower right for resizable windows.
- **Menu_Bar**: The 19 px high bar at the top of the Desktop with the application icon, the menus File, Edit, Conference, and Participants, the Demo label while Demo_Mode is on, and the theme toggle.
- **Status_Strip**: One of the two gray strips under the video image of a video Mac_Window, showing measured frame rate and bitrate values.
- **Participant_List**: The Mac_Window that lists the connected participants in groups Visible Users, Hidden Users, and Lurkers with a total in its footer.
- **Chat_Window**: The Mac_Window presentation of the Talk_Window, with transcript, scrollbar, entry area, and the buttons Filter, Reset, and Config.
- **Audio_Panel**: The Mac_Window presentation of the Audio_Window, with speaker and microphone buttons and sliders, Push to Talk, and the PTT and Lurkers tabs.
- **Reflector_Message_Dialog**: The modal Mac dialog titled "Reflector Message" that reports a refused participant or a refused signaling connection.
- **Restored_Window**: The video Mac_Window titled with the participant display name followed by " (Restored)" that shows the Restored_Signal.
- **Bitmap_Font**: An open-licensed bitmap-style font file, used in the Chicago role (menus, titles, buttons) or the Geneva role (body text).
- **Evaluation_Dataset**: The curated collection of NASA-era and similar-era public-domain video and audio samples used to test restoration.
- **Evaluation_Harness**: The Python tooling that runs the Restoration_Adapter against the Evaluation_Dataset and reports metrics.
- **Attribution_Record**: The per-clip metadata that records the source, source URL, license, and attribution text of a sample.
- **Participant_Slot**: A position for one remote participant within a Session, of which v1 provides one.
- **Luma_Image**: An image reduced to one 8-bit grayscale channel, used for PSNR and SSIM computation.
- **Dependency_Audit**: The Python script, run in CI, that checks every direct dependency of every npm workspace package against the npm registry and every direct dependency of the Python project against the PyPI registry, and checks each against the Rejected_Package_List. The Dependency_Audit also reports Transitive_Dependencies of the Python project that fail the age rule as non-blocking warnings.
- **Rejected_Package_List**: The maintained list of npm and PyPI packages that the Dependency_Audit refuses, with the reason for each.
- **Contract_Artifacts**: The committed files generated from the Python models: the OpenAPI schema of the FastAPI application, the JSON Schema of the signaling messages, and the TypeScript types generated from them.
- **Project_Repository**: The source repository of the Videophone_App, Signaling_Server, Restoration_Proxy, Evaluation_Harness, and Contract_Artifacts.

## Requirements

### Requirement 1: Peer-to-Peer Call Setup

**User Story:** As a caller, I want to start a direct call with another caller, so that our video and voice travel peer to peer.

#### Acceptance Criteria

1. WHEN a caller initiates a call, THE Videophone_App SHALL send a session offer to the Signaling_Server addressed to the selected contact.
2. WHEN the Signaling_Server receives a session offer, THE Signaling_Server SHALL forward the offer to the addressed peer within 1 second.
3. WHEN both peers have exchanged session descriptions and ICE candidates, THE Videophone_App SHALL establish a Peer_Connection.
4. WHILE a Session is active, THE Videophone_App SHALL send video, audio, chat, and Whiteboard data over the Peer_Connection without relaying media through the Signaling_Server.
5. IF the Peer_Connection is not established within 30 seconds of the offer, THEN THE Videophone_App SHALL end the setup attempt and display a connection-failed message.
6. IF the Peer_Connection is lost during a Session, THEN THE Videophone_App SHALL notify the caller and end the Session within 10 seconds.
7. WHEN a caller ends a Session, THE Videophone_App SHALL close the Peer_Connection and release the camera and microphone.

### Requirement 2: Group Call Extensibility

**User Story:** As a developer, I want the signaling and session model to accommodate more than two participants later, so that Reflector-style group calls can be added without redesign.

#### Acceptance Criteria

1. THE Videophone_App SHALL represent each remote participant in a Session as a Participant_Slot.
2. THE Signaling_Server SHALL address signaling messages by Session identifier and participant identifier.
3. THE Videophone_App SHALL provide exactly one Participant_Slot per Session in v1.
4. WHEN a signaling message carries an unknown participant identifier, THE Signaling_Server SHALL reject the message with an error code.
5. IF a third participant is refused because the Participant_Slot capacity is full, THEN THE Videophone_App SHALL display the Reflector_Message_Dialog with the message "Sorry, maximum number of users exceeded."
6. IF the Signaling_Server closes the connection with code 1008 because of a duplicate participant identifier or a disallowed origin, THEN THE Videophone_App SHALL display the Reflector_Message_Dialog with the refusal reason received from the Signaling_Server.
7. THE Reflector_Message_Dialog SHALL be titled "Reflector Message", show a document icon, and provide a default "OK" button with a double border that closes the dialog when activated.
8. WHILE the Reflector_Message_Dialog is displayed, THE Videophone_App SHALL keep keyboard focus inside the Reflector_Message_Dialog and SHALL activate the "OK" button on the Enter key.

### Requirement 3: Caller ID Alert

**User Story:** As a caller, I want to see who is calling before I answer, so that I can decide whether to accept.

#### Acceptance Criteria

1. WHEN an incoming session offer arrives, THE Videophone_App SHALL display the Caller_ID_Alert containing the caller's display name within 500 ms.
2. WHEN an incoming session offer arrives, THE Videophone_App SHALL play an alert sound.
3. WHEN the caller accepts the Caller_ID_Alert, THE Videophone_App SHALL answer the offer and begin Peer_Connection setup.
4. WHEN the caller declines the Caller_ID_Alert, THE Videophone_App SHALL send a decline message to the Signaling_Server.
5. IF the Caller_ID_Alert receives no response within 30 seconds, THEN THE Videophone_App SHALL decline the call and record a missed-call entry.
6. WHERE the incoming caller matches a Phone_Book entry, THE Videophone_App SHALL display the Phone_Book name in the Caller_ID_Alert.

### Requirement 4: Video Window

**User Story:** As a caller, I want a video window showing the remote caller, so that I can see the person I am talking to.

#### Acceptance Criteria

1. WHILE a Session is active, THE Video_Window SHALL display the remote video on a canvas according to the current View_Mode.
2. WHEN no video frame arrives for 3 seconds, THE Video_Window SHALL display a no-signal indicator rendered with the Active_Theme.
3. WHEN the caller resizes the Video_Window, THE Video_Window SHALL scale the displayed video while preserving aspect ratio.
4. WHERE the browser supports WebCodecs, THE Videophone_App SHALL use WebCodecs for video frame encoding and decoding.
5. WHERE the browser does not support WebCodecs, THE Videophone_App SHALL use a non-WebCodecs frame pipeline that provides the same Color_Mode and Compression_Profile behavior.

### Requirement 5: Audio Window

**User Story:** As a caller, I want an audio window, so that I can monitor and control sound.

#### Acceptance Criteria

1. WHILE a Session is active, THE Audio_Window SHALL display the input level and output level updated at least 10 times per second.
2. WHEN the caller activates mute, THE Videophone_App SHALL stop transmitting microphone audio.
3. WHEN the caller changes the output volume, THE Videophone_App SHALL apply the new volume to remote audio playback.

### Requirement 6: Talk Window Chat

**User Story:** As a caller, I want public and private chat, so that I can type messages alongside the call.

#### Acceptance Criteria

1. WHEN the caller sends a public message, THE Talk_Window SHALL transmit the message over the Peer_Connection and display the message in the public chat pane of both callers.
2. WHEN the caller sends a private message, THE Talk_Window SHALL transmit the message to the selected Participant_Slot only and display the message in the private chat pane of both callers.
3. WHEN a message arrives, THE Talk_Window SHALL display the sender's name with the message and omit a timestamp.
4. IF a message cannot be delivered, THEN THE Talk_Window SHALL mark the message as undelivered.
5. IF a message exceeds 1000 characters, THEN THE Talk_Window SHALL reject the message and display the length limit.

### Requirement 7: Local Window

**User Story:** As a caller, I want a local window, so that I can see and control what I am sending.

#### Acceptance Criteria

1. WHILE the camera is active, THE Local_Window SHALL display the local camera preview.
2. WHEN the caller toggles the camera off, THE Videophone_App SHALL stop capturing and transmitting video.
3. WHEN the caller selects a different camera, THE Videophone_App SHALL switch the capture source without ending the Session.
4. IF camera access is denied or the camera is unavailable, THEN THE Local_Window SHALL display an error message and THE Videophone_App SHALL continue the Session with audio only.

### Requirement 8: Picture Adjustment

**User Story:** As a caller, I want picture adjustment, so that I can tune the displayed image.

#### Acceptance Criteria

1. WHEN the caller changes brightness, contrast, or color saturation in the Picture_Adjust_Panel, THE Videophone_App SHALL apply the change to the Video_Window within 100 ms.
2. THE Picture_Adjust_Panel SHALL accept values from 0 to 100 for each adjustment.
3. WHEN the caller activates reset, THE Picture_Adjust_Panel SHALL restore all adjustments to their default values.
4. WHILE Color_Mode is Grayscale_4bit, THE Picture_Adjust_Panel SHALL disable the color saturation control.

### Requirement 9: Transmission Control

**User Story:** As a caller, I want to control transmission settings, so that I can match the call to my connection.

#### Acceptance Criteria

1. THE Transmission_Control SHALL provide a frame rate setting from 1 to 30 frames per second.
2. THE Transmission_Control SHALL provide a bitrate setting from 16 kbps to 2000 kbps.
3. WHEN the caller changes the frame rate or bitrate, THE Videophone_App SHALL apply the new value to outgoing video within 2 seconds without ending the Session.
4. THE Transmission_Control SHALL display the measured outgoing frame rate and bitrate, updated at least once per second.
5. IF the measured available bandwidth falls below the configured bitrate, THEN THE Videophone_App SHALL display a bandwidth warning.

### Requirement 10: Color Mode

**User Story:** As a caller, I want selectable color depth, so that I can choose between the authentic retro look and full color.

#### Acceptance Criteria

1. THE Videophone_App SHALL offer Color_Mode values Grayscale_4bit and Color_24bit.
2. WHERE Color_Mode is Grayscale_4bit, THE Videophone_App SHALL quantize outgoing video to 16 gray levels.
3. WHERE Color_Mode is Color_24bit, THE Videophone_App SHALL encode outgoing video with 8 bits per color channel.
4. WHEN the caller changes Color_Mode during a Session, THE Videophone_App SHALL apply the change to outgoing video within 2 seconds.
5. THE Videophone_App SHALL default Color_Mode to Grayscale_4bit.

### Requirement 11: Compression Profile

**User Story:** As a caller, I want standard and high-resolution compression settings, so that I can trade quality against bandwidth.

#### Acceptance Criteria

1. THE Videophone_App SHALL offer Compression_Profile values Standard and High_Res.
2. WHERE Compression_Profile is Standard, THE Videophone_App SHALL encode outgoing video at 160x120 pixels.
3. WHERE Compression_Profile is High_Res, THE Videophone_App SHALL encode outgoing video at 320x240 pixels.
4. WHEN the caller changes Compression_Profile during a Session, THE Videophone_App SHALL apply the change to outgoing video within 2 seconds.
5. THE Videophone_App SHALL default Compression_Profile to Standard.

### Requirement 12: LPC-10 Voice

**User Story:** As a caller, I want voice encoded with LPC-10, so that calls sound like the original era.

#### Acceptance Criteria

1. WHILE a Session is active and microphone audio is transmitted, THE LPC10_Vocoder SHALL encode microphone audio into LPC-10 frames at 2400 bits per second.
2. WHEN LPC-10 frames arrive, THE LPC10_Vocoder SHALL decode the frames into audio for playback.
3. THE LPC10_Vocoder SHALL resample input audio to 8 kHz before encoding.
4. IF an LPC-10 frame is lost or corrupt, THEN THE LPC10_Vocoder SHALL repeat the previous decoded frame parameters for that frame interval.
5. FOR ALL valid audio inputs, encoding then decoding SHALL produce audio of the same duration as the input, within 22.5 ms.
6. THE Videophone_App SHALL run LPC10_Vocoder encoding and decoding inside a Web Audio AudioWorklet.

### Requirement 13: Hosted AI Restoration Through the Proxy

**User Story:** As a caller, I want AI restoration of the remote video and audio, so that I can see and hear a cleaned-up version of the retro signal.

#### Acceptance Criteria

1. WHERE restoration is enabled, THE Videophone_App SHALL sample received Authentic_Signal frames at the configured Sampling_Rate and send each sampled frame to the Restoration_Proxy.
2. WHERE restoration is enabled, THE Videophone_App SHALL send received Authentic_Signal audio to the Restoration_Proxy as Audio_Clips.
3. THE Restoration_Adapter SHALL be a LangChain_Core Runnable that accepts a Restoration_Request for a frame or an Audio_Clip and returns a Restoration_Result of the same kind, independent of the underlying Restoration_Provider and model.
4. THE Restoration_Proxy SHALL read the Restoration_Provider identifier, the identifiers of the fallback Restoration_Providers in order, the video model identifier, the audio model identifier, model parameters, endpoints, API keys, the maximum attempts per provider, and the maximum concurrent provider calls from the Restoration_Config.
5. WHEN the Restoration_Config specifies a different provider or model identifier, THE Restoration_Proxy SHALL route requests to the newly configured provider or model without changes to Videophone_App code.
6. WHEN a restored frame or restored Audio_Clip is returned within the Latency_Budget, THE Videophone_App SHALL display or play the result as the Restored_Signal.
7. THE Videophone_App SHALL keep Restored_Signal frames in presentation order with their source frames.
8. WHERE restoration is disabled, THE Videophone_App SHALL display only the Authentic_Signal and send no frames or Audio_Clips to the Restoration_Proxy.
9. THE Videophone_App SHALL play the Authentic_Signal video and audio without adding delay for restoration.
10. THE Restoration_Config SHALL accept a Sampling_Rate from 0.5 to 2 frames per second, a Latency_Budget from 500 ms to 30000 ms, a maximum of 1 to 5 attempts per provider, and a maximum concurrency of at least 1 provider call, and SHALL default to 1 frame per second, 3000 ms, 2 attempts, and 4 concurrent provider calls.
11. IF the Restoration_Config contains a Sampling_Rate, a Latency_Budget, a maximum attempts value, or a maximum concurrency value outside the accepted range, or a Provider_Chain that names an unknown provider or names a provider twice, THEN THE Restoration_Proxy SHALL reject the configuration and report the invalid value at startup.
12. WHERE a fallback Restoration_Provider is configured, IF an attempt on a Restoration_Provider fails and the Latency_Budget of the Restoration_Request has not elapsed, THEN THE Restoration_Proxy SHALL send the same Restoration_Request to the next Restoration_Provider in the Provider_Chain.
13. IF a provider attempt fails with a transient error and the Latency_Budget of the Restoration_Request has not elapsed, THEN THE Restoration_Proxy SHALL retry the attempt on the same Restoration_Provider until the configured maximum attempts per provider is reached. A transient error is a network error, an attempt timeout, or an HTTP 429, 500, 502, or 504 response from the Restoration_Provider.
14. IF the Latency_Budget of a Restoration_Request has elapsed, THEN THE Restoration_Proxy SHALL start no further provider attempt for that Restoration_Request and SHALL return the provider-timeout error code.
15. THE Restoration_Proxy SHALL limit concurrent calls to Restoration_Providers to the configured maximum concurrency, and the time that a call waits for a free slot SHALL count toward the Latency_Budget.

### Requirement 14: Restoration Proxy and API Key Protection

**User Story:** As an operator, I want provider API keys kept on the server, so that callers and browsers cannot read or misuse them.

#### Acceptance Criteria

1. THE Restoration_Proxy SHALL hold all Restoration_Provider API keys in server-side environment variables.
2. THE Videophone_App SHALL send restoration requests only to the Restoration_Proxy and not to the Restoration_Provider.
3. THE Restoration_Proxy SHALL omit Restoration_Provider API keys from all responses, error messages, and log output, including the messages of exceptions raised by LangChain_Core components.
4. THE frontend build output SHALL contain no Restoration_Provider API key.
5. WHEN the Restoration_Proxy receives a restoration request, THE Restoration_Proxy SHALL forward the request to the configured Restoration_Provider with the API key attached by the Restoration_Proxy.
6. IF a restoration request is malformed or exceeds the maximum payload size defined in the Restoration_Config, THEN THE Restoration_Proxy SHALL reject the request with an error code without calling the Restoration_Provider.
7. IF the API key of the primary Restoration_Provider is missing from the environment, THEN THE Restoration_Proxy SHALL report the missing key at startup and respond to restoration requests with a restoration-unavailable error code.
8. THE Restoration_Proxy SHALL run with Tracing disabled and SHALL attach no tracer callback to any invocation of the Restoration_Adapter.
9. IF an environment variable of the LANGSMITH_ or LANGCHAIN_ families enables Tracing or supplies a tracing API key or endpoint, THEN THE Restoration_Proxy SHALL report the variable name at startup and exit with status 1.
10. THE Restoration_Proxy SHALL send frame and audio content only to the Restoration_Providers of the Provider_Chain.
11. IF the API key or endpoint of a fallback Restoration_Provider is missing from the environment, THEN THE Restoration_Proxy SHALL report the missing value at startup and omit that Restoration_Provider from the Provider_Chain.

### Requirement 15: Restoration Rate and Cost Limiting

**User Story:** As an operator, I want a cap on restoration requests, so that hosted inference costs stay bounded.

#### Acceptance Criteria

1. THE Restoration_Proxy SHALL enforce a Rate_Limit on restoration requests per Session, with a default of 120 requests per minute.
2. IF the number of restoration requests from a Session within the preceding 60 seconds reaches the Rate_Limit, THEN THE Restoration_Proxy SHALL reject further requests from that Session with a rate-limited error code and a retry-after value, without calling the Restoration_Provider.
3. WHEN the Restoration_Proxy rejects a request because of the Rate_Limit, THE Videophone_App SHALL display the Authentic_Signal in the restored pane and show a rate-limited indicator.
4. WHEN the Rate_Limit window no longer contains the Rate_Limit number of requests, THE Restoration_Proxy SHALL accept restoration requests from that Session again.
5. THE Restoration_Proxy SHALL read the Rate_Limit from the Restoration_Config and accept any positive integer value.
6. THE Restoration_Proxy SHALL record the count of restoration requests per Session so that the cost of a Session is auditable.
7. WHEN the Restoration_Proxy accepts a restoration request under the Rate_Limit, THE Restoration_Proxy SHALL count the request once, regardless of the number of provider attempts that follow.

### Requirement 16: Restoration Fallback and Recovery

**User Story:** As a caller, I want restoration to degrade gracefully, so that the call stays usable when the hosted AI service is slow or down.

#### Acceptance Criteria

1. IF a restored frame is not returned within the Latency_Budget, THEN THE Videophone_App SHALL display the corresponding Authentic_Signal frame in the restored pane.
2. IF 3 consecutive sampled frames exceed the Latency_Budget, THEN THE Videophone_App SHALL suspend restoration requests and display the Authentic_Signal in the restored pane.
3. IF the Restoration_Proxy returns an error or is unreachable, THEN THE Videophone_App SHALL display the Authentic_Signal in the restored pane and show a restoration-unavailable indicator.
4. WHILE restoration is suspended, THE Videophone_App SHALL probe the Restoration_Proxy every 30 seconds and resume restoration after a probe returns within the Latency_Budget.
5. WHILE restoration is pending or suspended, THE Videophone_App SHALL keep video and audio playback uninterrupted.
6. THE Videophone_App SHALL display the current restoration state, one of Active, Degraded, or Unavailable.
7. IF a restored Audio_Clip is not returned within the Latency_Budget, THEN THE Videophone_App SHALL continue playing the Authentic_Signal audio and discard the late Audio_Clip.

### Requirement 17: Restored View Lag Display

**User Story:** As a caller, I want to see how far the restored view lags behind live, so that I understand what I am looking at.

#### Acceptance Criteria

1. WHILE the Restored_Signal is displayed, THE Video_Window SHALL show the current Restoration_Lag in seconds, rounded to one decimal place.
2. WHILE the Restored_Signal is displayed, THE Video_Window SHALL update the displayed Restoration_Lag at least once per second.
3. THE Video_Window SHALL label the restored pane as delayed.
4. WHILE the restored pane displays the Authentic_Signal because of fallback, THE Video_Window SHALL show a lag of 0.0 seconds and a fallback label.
5. THE Videophone_App SHALL display each Restored_Signal frame no earlier than the time that frame is returned by the Restoration_Proxy.

### Requirement 18: Authentic and Restored Comparison

**User Story:** As a caller, I want to compare authentic and restored video, so that I can see what restoration changes.

#### Acceptance Criteria

1. THE Videophone_App SHALL offer View_Mode values Authentic_Only, Restored_Only, and Side_By_Side.
2. WHEN the caller selects Side_By_Side, THE Video_Window SHALL show the live Authentic_Signal and the delayed Restored_Signal next to each other, each labeled.
3. WHEN the caller changes View_Mode, THE Video_Window SHALL apply the new View_Mode within 200 ms.
4. WHILE View_Mode is Side_By_Side, THE Videophone_App SHALL display the Authentic_Signal frame that matches the source frame of the displayed Restored_Signal frame as a freeze-frame reference WHERE the caller enables the matched-frame option.
5. WHERE restoration is disabled, THE Videophone_App SHALL restrict View_Mode to Authentic_Only.

### Requirement 19: Phone Book

**User Story:** As a caller, I want a phone book, so that I can save and call contacts quickly.

#### Acceptance Criteria

1. WHEN the caller adds a contact with a name and address, THE Phone_Book SHALL store the contact in IndexedDB.
2. WHEN the caller edits or deletes a contact, THE Phone_Book SHALL persist the change in IndexedDB.
3. WHEN the caller selects a contact and activates call, THE Videophone_App SHALL initiate a call to that contact.
4. THE Phone_Book SHALL retain contacts across application restarts.
5. IF the caller adds a contact with an empty name or an empty address, THEN THE Phone_Book SHALL reject the entry and display a validation message.
6. IF the caller adds a contact whose address matches an existing contact, THEN THE Phone_Book SHALL reject the entry and display a duplicate message.

### Requirement 20: Whiteboard

**User Story:** As a caller, I want a shared whiteboard, so that we can draw together during a call.

#### Acceptance Criteria

1. WHEN a caller adds, modifies, or deletes a Whiteboard_Element, THE Whiteboard SHALL transmit the changed Whiteboard_Elements over the Peer_Connection and render them for both callers within 500 ms.
2. THE Whiteboard SHALL provide drawing tools, pen color selection, pen width selection, and a clear command.
3. WHEN either caller activates clear, THE Whiteboard SHALL remove every Whiteboard_Element present on that caller's Whiteboard from the display of both callers.
4. WHEN Whiteboard_Element updates from both callers arrive concurrently or in different orders, THE Whiteboard SHALL converge to the same set of Whiteboard_Elements, with identical identifiers, versions, and contents, on both sides.
5. WHEN the whiteboard channel of the Peer_Connection opens, THE Whiteboard SHALL send the complete current set of Whiteboard_Elements to the other caller.
6. WHILE the Halloween_Theme is the Active_Theme, THE Whiteboard SHALL render with a dark color palette consistent with the Halloween_Theme.
7. THE Videophone_App SHALL exclude the Whiteboard library from the initial application bundle.
8. WHEN the caller opens the Whiteboard window for the first time, THE Videophone_App SHALL load the Whiteboard library on demand.
9. IF Whiteboard_Element updates arrive before the Whiteboard library has loaded, THEN THE Videophone_App SHALL retain the updates and apply them when loading completes.

### Requirement 21: CU-SeeMe Interface and Theme

**User Story:** As a caller, I want a CU-SeeMe-style interface with a faithful gray default look and an optional Halloween theme, so that the application feels like the original with a seasonal twist when I want it.

#### Acceptance Criteria

1. THE Videophone_App SHALL present Video_Window, Audio_Window, Talk_Window, Local_Window, Picture_Adjust_Panel, Transmission_Control, Phone_Book, and Whiteboard as separate draggable and resizable Mac_Windows on the Desktop, together with the Restored_Window and the Participant_List.
2. THE Videophone_App SHALL render window chrome, buttons, and fonts in the Active_Theme, using the Classic_Theme by default.
3. WHEN the caller closes and reopens the application, THE Videophone_App SHALL restore each window's position and size from localStorage.
4. THE Videophone_App SHALL store window layout and caller preferences in localStorage.
5. THE Videophone_App SHALL provide a keyboard-accessible control for every button and setting.
6. THE Videophone_App SHALL provide text contrast of at least 4.5:1 against its background in both the Classic_Theme and the Halloween_Theme.
7. THE Videophone_App SHALL provide a theme toggle menu item that switches the Active_Theme between the Classic_Theme and the Halloween_Theme without changing any window position, size, or layout.
8. WHEN the caller selects a theme, THE Videophone_App SHALL store the selection in localStorage and restore it when the application restarts.
9. THE Videophone_App SHALL render the Classic_Theme and the Halloween_Theme with the same layout and window chrome.
10. THE Videophone_App SHALL show a visible focus indicator on every keyboard-focusable control in both themes.
11. THE Videophone_App SHALL open a secondary window (Restored_Window, Phone_Book, Picture_Adjust_Panel, Transmission_Control, Local_Window, Whiteboard) from a menu item in the Menu_Bar, and SHALL open only the local video window, the remote video window, the Audio_Panel, the Chat_Window, and the Participant_List on first start.
12. WHEN the caller activates the close box of a Mac_Window, THE Videophone_App SHALL hide that window without ending the Session and SHALL offer a menu item that shows the window again.
13. THE Videophone_App SHALL allow the caller to drag and resize every Mac_Window, including each video window, and SHALL keep every Mac_Window inside the Desktop_Area.
14. WHEN the caller presses an arrow key while the title bar of a Mac_Window has keyboard focus, THE Videophone_App SHALL move the Mac_Window by 8 px in the arrow direction, and WHEN the caller presses Shift with an arrow key, THE Videophone_App SHALL resize the Mac_Window by 8 px in the arrow direction, within the Desktop_Area.
15. WHEN the Videophone_App starts with no stored layout of the current layout version, THE Videophone_App SHALL place the five default windows with these positions and sizes in CSS pixels, given as x, y, width, height from the top left of the Desktop: Audio_Panel 16, 36, 96, 222; local video window 128, 36, 162, 186; remote video window 306, 36, 162, 186; Chat_Window 128, 238, 402, 149; Participant_List 546, 238, 204, 82. The restored window is closed by default and, when opened, appears at 484, 36, 162, 186, beside the remote window with a 16 px gap, so Side_By_Side does not overlap another default window at viewports of 766 by 403 or more.
16. IF a default window or a stored window does not fit inside the Desktop_Area of the current viewport, THEN THE Videophone_App SHALL move that window into the Desktop_Area, and SHALL reduce its size to the Desktop_Area size only WHERE the window is larger than the Desktop_Area.
17. WHEN the caller opens a secondary window that has no stored position, THE Videophone_App SHALL place the secondary window (other than the restored window) at 40, 40 for the first such window and offset each further such window by 16 px right and 16 px down, kept inside the Desktop_Area.
18. THE Videophone_App SHALL store the window layout in localStorage under a layout version, and SHALL discard any stored layout of an older layout version.
19. WHEN the caller resizes a video window, THE Videophone_App SHALL scale the 160 by 120 pixel video image to the new content size with nearest-neighbour scaling.
20. WHILE the viewport is at least 766 by 403 CSS pixels (the area the five default windows need, including the 20 px menu bar), THE Videophone_App SHALL place the five default windows so that no default window overlaps another default window, and WHILE the viewport is smaller, THE Videophone_App SHALL apply the fit-into-view behaviour of criterion 16.

### Requirement 22: WebRTC Connectivity Configuration

**User Story:** As an operator, I want configurable ICE servers, so that calls connect across typical networks.

#### Acceptance Criteria

1. THE Videophone_App SHALL use the public Google STUN_Server as the default ICE server.
2. WHERE TURN credentials are provided to the Signaling_Server through environment variables, THE Videophone_App SHALL add the TURN_Server (Metered, Twilio, or a self-hosted coturn) returned by the Signaling_Server to the ICE server list.
3. WHERE no TURN credentials are provided, THE Videophone_App SHALL operate with the STUN_Server only.
4. IF the Peer_Connection fails with the STUN_Server only, THEN THE Videophone_App SHALL display a message stating that a TURN_Server may be required.
5. THE Videophone_App SHALL obtain TURN credentials at runtime from the Signaling_Server where the TURN provider issues time-limited credentials.

### Requirement 23: Deployment Topology

**User Story:** As an operator, I want a deployment layout that supports persistent connections, so that signaling and restoration run reliably.

#### Acceptance Criteria

1. THE Videophone_App SHALL be buildable as a static site deployable to Vercel.
2. THE Signaling_Server and Restoration_Proxy SHALL run as a single long-running Python FastAPI service, served by uvicorn from a container image, deployable to Fly.io or Render.
3. THE Videophone_App SHALL read the Signaling_Server and Restoration_Proxy base URLs from build-time configuration.
4. WHEN the Videophone_App connects to the Signaling_Server over WebSocket, THE Signaling_Server SHALL accept the connection only from origins listed in its configuration.
5. IF the WebSocket connection to the Signaling_Server closes unexpectedly, THEN THE Videophone_App SHALL attempt reconnection and display a reconnecting indicator.

### Requirement 24: NASA-Era Dataset Curation

**User Story:** As a researcher, I want a curated NASA-era dataset, so that restoration quality can be evaluated on period-appropriate material.

#### Acceptance Criteria

1. THE Evaluation_Dataset SHALL obtain samples from the NASA Image and Video Library (images.nasa.gov) and the Internet Archive.
2. THE Evaluation_Dataset SHALL contain only samples that are in the public domain or whose license permits redistribution or research use.
3. THE Evaluation_Dataset SHALL record an Attribution_Record for each clip, containing the source, source URL, license, and attribution text.
4. THE Evaluation_Dataset SHALL record, for each sample, the capture year, the media type, and the duration.
5. THE Evaluation_Dataset SHALL include samples that span video, audio, and combined audio-video media types.
6. WHEN a sample is added, THE Evaluation_Harness SHALL validate that all required metadata fields and the Attribution_Record are present and reject the sample if any is missing.
7. THE Evaluation_Dataset SHALL provide a documented split into tuning samples and held-out test samples with no overlap between the two sets.

### Requirement 25: Restoration Evaluation

**User Story:** As a researcher, I want repeatable restoration testing, so that I can compare models and verify fallback behavior.

#### Acceptance Criteria

1. WHEN the Evaluation_Harness runs, THE Evaluation_Harness SHALL degrade each test sample to the selected Color_Mode and Compression_Profile, pass the result through the Restoration_Adapter, and compute PSNR and SSIM against the original sample.
2. THE Evaluation_Harness SHALL compute PSNR and SSIM on Luma_Images using the scikit-image library, with PSNR using a peak value of 255 and SSIM following Wang et al. 2004 with an 11x11 gaussian window, a sigma of 1.5, K1 of 0.01, K2 of 0.03, a dynamic range of 255, and population covariance.
3. WHEN the Evaluation_Harness completes a run, THE Evaluation_Harness SHALL write a report containing the provider identifier, the model identifier, per-sample PSNR and SSIM, and the mean of each metric.
4. THE Evaluation_Harness SHALL measure and report the per-request restoration latency, including the 95th percentile, and the count of requests that exceeded the Latency_Budget.
5. WHERE a simulated delay or failure is configured, THE Evaluation_Harness SHALL run the scenario against the Restoration_Proxy and publish the observed proxy responses as a scenario file that the Videophone_App test suite replays to verify that the Videophone_App falls back to the Authentic_Signal as specified in Requirement 16.
6. WHERE the Evaluation_Harness runs in replay mode with recorded Restoration_Provider responses, THE Evaluation_Harness SHALL produce identical metric values for the same model identifier, dataset, and settings.
7. WHEN two model identifiers are configured, THE Evaluation_Harness SHALL produce a comparison report with both models' metrics side by side.
8. WHEN the Evaluation_Harness runs against a live Restoration_Provider, THE Evaluation_Harness SHALL honor the Rate_Limit of the Restoration_Proxy.
9. WHEN a restored image has dimensions that differ from the reference image, THE Evaluation_Harness SHALL resize the restored image to the reference dimensions before computing metrics.
10. WHEN the Evaluation_Harness compares two identical Luma_Images, THE Evaluation_Harness SHALL report an SSIM of 1 and a PSNR of 100 dB.

### Requirement 26: Automated Test Coverage

**User Story:** As a developer, I want property-based tests alongside example tests, so that core behaviors are verified across many inputs.

#### Acceptance Criteria

1. THE Videophone_App and its shared TypeScript packages SHALL be tested with Vitest.
2. THE property-based tests SHALL run at least 100 iterations per property, using fast-check for TypeScript code and Hypothesis for Python code.
3. THE property-based tests SHALL cover LPC10_Vocoder round-trip duration, Whiteboard convergence, Phone_Book validation, Rate_Limit enforcement, restoration fallback state transitions, Restoration_Provider failover ordering, retry bounds under the Latency_Budget, disabled Tracing, and the Dependency_Audit decision rules.
4. THE Project_Repository SHALL include a Playwright smoke test in which two browser contexts with fake media devices complete a call through a running uvicorn server.
5. THE Signaling_Server, Restoration_Proxy, Evaluation_Harness, and Dependency_Audit SHALL be tested with pytest.
6. THE Project_Repository SHALL run the Vitest suite and the pytest suite in CI on every pull request.

### Requirement 27: Dependency Policy

**User Story:** As a maintainer, I want only current and maintained packages, so that the project avoids stale, deprecated, and abandoned dependencies.

#### Acceptance Criteria

1. THE Project_Repository SHALL add a third-party npm or PyPI package as a direct dependency only WHEN the latest release of that package in its registry is dated within the preceding 12 months and the package is not deprecated, yanked, or marked inactive in that registry.
2. THE Project_Repository SHALL record the verified version and release date of every direct dependency in the dependency tables of the design document.
3. IF a direct dependency of any npm workspace package or of the Python project is marked deprecated in the npm registry, or its latest PyPI release is yanked or classified as inactive, THEN THE Dependency_Audit SHALL fail and name the package.
4. IF the latest registry release of a direct dependency is older than 18 months, THEN THE Dependency_Audit SHALL fail and name the package.
5. IF a direct dependency appears on the Rejected_Package_List, THEN THE Dependency_Audit SHALL fail and name the package and the reason.
6. WHEN the latest registry release of a direct dependency is older than 12 months and not older than 18 months, THE Dependency_Audit SHALL report a warning naming the package without failing.
7. THE Dependency_Audit SHALL run on every pull request and on a weekly schedule.
8. THE Project_Repository SHALL configure automated dependency update proposals at a weekly interval for npm, Python, Docker, and GitHub Actions dependencies.
9. IF a vulnerability audit of the npm dependencies or the Python dependencies reports a vulnerability of high severity or above, THEN THE Dependency_Audit SHALL fail and name the affected package.
10. WHEN a Transitive_Dependency of the Python project has a latest release older than 12 months or is deprecated, yanked, or marked inactive, THE Dependency_Audit SHALL report a warning that names the package and the direct dependency that requires the package, without failing.
11. THE Project_Repository SHALL document in the design document each Transitive_Dependency that produces an audit warning, with the reason the Transitive_Dependency is accepted.

### Requirement 28: Typed API Contracts

**User Story:** As a developer, I want the browser types and message validators generated from the Python server models, so that the frontend and the server cannot drift apart.

#### Acceptance Criteria

1. THE Project_Repository SHALL generate the TypeScript types of the Restoration_Proxy HTTP API from the OpenAPI schema published by the FastAPI application.
2. THE Signaling_Server SHALL define every signaling message as a pydantic model and export the JSON Schema of those models as a Contract_Artifact.
3. WHEN the Videophone_App receives a signaling message, THE Videophone_App SHALL validate the message with a validator whose type is checked against the generated signaling types.
4. IF a Contract_Artifact committed to the Project_Repository differs from the artifact generated from the current Python models, THEN THE CI pipeline SHALL fail and name the stale file.
5. THE Signaling_Server SHALL reject a signaling message that does not conform to the exported JSON Schema and SHALL NOT forward the message.

### Requirement 29: Faithful CU-SeeMe interface

**User Story:** As a caller, I want the interface to look and behave like the original 1990s Macintosh CU-SeeMe, so that the application feels authentic.

#### Acceptance Criteria

1. THE Videophone_App SHALL render the Desktop so that it fills the browser viewport, using normal CSS pixels.
2. THE Videophone_App SHALL apply no application zoom and no integer scaling to the Desktop, and SHALL leave browser zoom and devicePixelRatio to the browser.
3. THE Videophone_App SHALL render canvases, icons, and sprites with the CSS property image-rendering set to pixelated or crisp-edges, and SHALL set imageSmoothingEnabled to false on every canvas context.
4. WHEN the caller drags or resizes a window with a pointer, THE Videophone_App SHALL keep the window edge under the pointer to within 1 CSS pixel.
5. THE Videophone_App SHALL draw the Desktop background as a 1 px checkerboard of the colors #a0a0a0 and #606060 in the Classic_Theme.
6. THE Menu_Bar SHALL be 19 px high with a 1 px black line below it and SHALL contain a generic application icon, the menus File, Edit, Conference, and Participants, and the theme toggle.
7. THE Videophone_App SHALL NOT display the Apple logo, desktop icons, or a Finder window.
8. THE Videophone_App SHALL render each Mac_Window with a 1 px black outline, a title bar of 18 px with horizontal pinstripes on both sides of the centered title, a close box at the left, and a zoom box at the right, and SHALL render a grow box at the lower right of each resizable Mac_Window.
9. THE Videophone_App SHALL render window chrome without rounded corners, gradients, blur, alpha transparency, blurred shadows, fractional pixel sizes, or rem units, except for the default-button ring defined in criterion 46.
10. WHEN the caller activates the zoom box of a Mac_Window that has no grow box, THE Videophone_App SHALL toggle the Mac_Window between its full height and a collapsed height that shows only the title bar.
11. WHEN the caller activates the zoom box of a Mac_Window that has a grow box, THE Videophone_App SHALL toggle the Mac_Window between its default size and its previous size.
12. THE Videophone_App SHALL place the two video windows, the Audio_Panel, the Chat_Window, and the Participant_List at the default positions and sizes defined in Requirement 21, with 16 px margins and every window inside the Desktop_Area.
13. THE Videophone_App SHALL title the local video window and the remote video window with the display name of the participant shown, else with the peer identifier of that participant, else with "CU-SeeMe User".
14. THE Videophone_App SHALL render each video window with a 160 by 120 pixel video image at its initial size of 162 by 186 pixels, a title strip, and two Status_Strips of 22 px and 24 px height.
15. THE first Status_Strip SHALL show the measured frame rate in frames per second, the connection state, and the frame rate cap in the form ".5 fps  *WAITING*  (45 cap)", where the frame rate is the measured value and the cap is the frame rate limit of the Transmission_Control.
16. THE second Status_Strip SHALL show the measured bitrate in Kbps and the bitrate cap in the form "Receiving:  0 Kbps(105 cap)", where the bitrate is the measured value and the cap is the bitrate limit of the Transmission_Control.
17. WHILE no statistic has been measured, THE Status_Strip SHALL show 0 for the missing value.
18. WHILE the Restored_Signal is displayed in the Restored_Window, THE Restored_Window SHALL show the text "Lag" followed by the Restoration_Lag in seconds with one decimal place in its Status_Strip, and SHALL show the text "fallback" WHILE the restored pane displays the Authentic_Signal because of fallback.
19. THE Videophone_App SHALL title the Restored_Window with the participant display name followed by " (Restored)".
20. WHILE View_Mode is Authentic_Only, THE Videophone_App SHALL keep the Restored_Window closed.
21. WHILE View_Mode is Side_By_Side, THE Videophone_App SHALL keep both the remote video window and the Restored_Window open and not collapsed.
22. WHILE View_Mode is Restored_Only, THE Videophone_App SHALL keep the Restored_Window open and SHALL collapse the remote video window to its title bar.
23. WHEN the caller changes View_Mode, THE Videophone_App SHALL open, close, or collapse the affected windows within 200 ms.
24. THE Participant_List SHALL list the connected participants under "Visible Users (N)", where N is the number of connected participants, and SHALL show "Hidden Users (0)" and "Lurkers (0)" in v1.
25. THE Participant_List SHALL show a footer with the total number of connected participants in the form "N participants", with "1 participant" for N equal to 1.
26. THE Participant_List SHALL show each row from real participant data only, with an audio indicator for each participant that is currently transmitting audio.
27. THE Chat_Window SHALL show each message of the Talk_Window as a plain line "Name: message" with the sender name in bold, without bubbles, avatars, or timestamps, in a scrollable transcript with a 15 px scrollbar, and SHALL provide a one-line entry area below the transcript.
28. WHEN the caller activates the Filter button, THE Chat_Window SHALL show a menu with the choices All, Public, and Private, and SHALL show only the messages that match the selected choice.
29. WHILE the Filter choice is Private, THE Chat_Window SHALL send entered messages as private messages, and WHILE the Filter choice is All or Public, THE Chat_Window SHALL send entered messages as public messages.
30. WHEN the caller activates the Reset button, THE Chat_Window SHALL clear the displayed transcript on the local side only and SHALL set the Filter choice to All.
31. THE Chat_Window SHALL show the Config button as disabled with the accessible description "Not available in this version".
32. THE Audio_Panel SHALL provide a speaker button and a microphone button, each with an accessible name, that mute remote playback and microphone transmission respectively.
33. WHEN the caller moves the speaker slider, THE Audio_Panel SHALL set the remote playback gain to the slider value on a scale from -30 dB to +10 dB with tick labels at +10, 0, -10, -20, and -30, and WHEN the caller moves the microphone slider, THE Audio_Panel SHALL set the microphone gain to the slider value on the same scale.
34. WHILE PTT mode is on, THE Audio_Panel SHALL transmit microphone audio only WHILE the Push to Talk button is held with the pointer or with the Space key.
35. WHEN the caller activates the PTT tab, THE Audio_Panel SHALL toggle PTT mode.
36. THE Audio_Panel SHALL show the Lurkers tab and the next-tab arrow as disabled with the accessible description "Not available in this version".
37. THE Videophone_App SHALL render menus, window titles, and buttons in a Bitmap_Font in the Chicago role, and transcript, Status_Strip, and Participant_List text in a Bitmap_Font in the Geneva role, at integer CSS pixel sizes chosen so that the cap height and x-height measured at 1x equal the reference (Chicago role: cap 9 px, x-height 7 px; Geneva role: cap 7 px, x-height 5 px) and so that the rendered text contains only black and white pixels at 1x.
38. THE Project_Repository SHALL record the licence and source of every font file in `apps/web/src/assets/fonts/README.md`, and SHALL include only font files whose open licence permits redistribution. The outline font ChicagoFLF was evaluated and rejected because it does not render with only black and white pixels in Chromium (71 to 110 grey levels at 11 to 16 px).
39. WHILE Demo_Mode is off, THE Videophone_App SHALL display only real data from the Session, the stores, and the measured statistics, and SHALL NOT display canned names, chat lines, directory entries, or statistics.
40. THE Phone_Book SHALL be rendered as a Mac_Window with a Directory Services button, a contact list, the buttons New, Remove, and Edit, a Nickname group with Name, Address, Send Video, Receive Video, Conference ID, and Password, and the buttons Call, Close, and Help, laid out as in the Phone Book of the fourth UI_Reference_Image.
41. WHILE Demo_Mode is off, THE Phone_Book SHALL list only contacts stored by the caller in IndexedDB, and THE Phone_Book SHALL show the Directory Services button, the Send Video, Receive Video, Conference ID, and Password controls, and the Help button as disabled with the accessible description "Not available in this version".
42. WHEN the application is shown, THE Menu_Bar SHALL provide the File menu with Connect..., Phone Book..., a Demo Mode toggle, and Hang Up; the Edit menu with Picture Adjust... and Local Window...; the Conference menu with Transmission Control..., Whiteboard..., the view modes Authentic_Only, Side_By_Side, and Restored_Only, and Matched Frame; and the Participants menu with a toggle for each window.
43. WHILE a menu is open, THE Menu_Bar SHALL move the selection with the arrow keys and SHALL close the menu on the Escape key.
44. THE Videophone_App SHALL render the title bar of an active Mac_Window from the top down as one row of #ccccff, alternating rows of #eeeeee and #777777, one row of #a3a3d7, and one black row, with the title centered on an #eeeeee plate, and SHALL render an inactive Mac_Window with a flat #eeeeee title bar and a #555555 title.
45. THE Videophone_App SHALL render each Mac_Window with a 1 px #000000 outline plus a 1 px black drop edge at the right and bottom, an 11 by 11 pixel close box at the left, an 11 by 11 pixel zoom box at the right, and a 15 by 15 pixel grow box with the nested-squares glyph at the lower right of each resizable Mac_Window.
46. THE Videophone_App SHALL render each button with a #cccccc face, a 1 px black outline, a #ffffff top-left bevel, and a #777777 bottom-right bevel, SHALL invert the bevel and shift the label 1 px down and right WHILE the button is pressed, and SHALL draw the default button of a dialog with an outer ring of 3 px corner rounding drawn as pixel steps without antialiasing.
47. THE Videophone_App SHALL render each scrollbar 15 px wide with a #dddddd track, a #777777 dot every 4 px, 1 px black borders, a white thumb with a 1 px black border, and 15 by 15 pixel arrow buttons with black pixel arrow glyphs, and SHALL show an empty track in an inactive Mac_Window.
48. THE Videophone_App SHALL take the Classic_Theme colors from the measured pixels of the UI_Reference_Images, and WHERE the UI_Reference_Images do not show a value, from the token set #cccccc, #dddddd, #ffffff, #777777, #555555, #666666, #333366, #666699, #aaaaaa, #ccccff, and #a3a3d7.
49. THE Audio_Panel SHALL show a segmented level meter built from discrete 2 px blocks, driven by the measured microphone level.
50. WHILE the Talk or Push to Talk button is held, THE Audio_Panel SHALL show that button depressed.
51. WHEN the caller activates File > Connect..., THE Videophone_App SHALL open the Connect_Dialog containing a single-line white text field with a 1 px black border for the peer identifier of the other caller, a default "Connect" button, and a "Cancel" button.
52. WHEN the caller presses Enter in the Connect_Dialog, THE Videophone_App SHALL activate the Connect button, and WHEN the caller presses Escape, THE Videophone_App SHALL activate the Cancel button.
53. WHILE the Connect_Dialog is displayed, THE Videophone_App SHALL keep keyboard focus inside the Connect_Dialog.
54. THE Phone_Book SHALL keep its own call action in addition to the Connect_Dialog.
55. THE Videophone_App SHALL display no IP address of any participant in any window, dialog, or title.

### Requirement 30: Demo Mode

**User Story:** As a presenter, I want a clearly fictional demo mode, so that I can show and test the full interface without a real call or network.

#### Acceptance Criteria

1. THE Videophone_App SHALL start with Demo_Mode off.
2. WHEN the page URL contains the query parameter demo=1, THE Videophone_App SHALL start with Demo_Mode on.
3. WHEN the caller toggles File > Demo Mode, THE Videophone_App SHALL switch Demo_Mode on or off.
4. WHILE Demo_Mode is on, THE Menu_Bar SHALL show the label "Demo".
5. WHILE Demo_Mode is on, THE Videophone_App SHALL supply Demo_Data consisting of clearly fictional participants, Status_Strip statistics, chat messages, and Phone_Book entries, an animated test-pattern video in both video windows, and a simulated restored view with simulated lag and fallback.
6. WHILE Demo_Mode is on, THE Videophone_App SHALL keep the Demo_Data Phone_Book entries separate from the IndexedDB store of the caller and SHALL write no Demo_Data to that store.
7. WHILE Demo_Mode is on, THE Videophone_App SHALL make no network request, including no Signaling_Server connection and no Restoration_Proxy request.
8. WHEN Demo_Mode is switched off, THE Videophone_App SHALL remove all Demo_Data from the displayed windows.
9. THE Project_Repository SHALL use the same Demo_Data in the Playwright screenshot tests.
10. WHEN the caller runs the Demo_Prepare_Script, THE Demo_Prepare_Script SHALL convert each curated clip found under `apps/server/build/curated/downloads/<id>/segment.mkv` whose manifest license is public-domain or CC0-1.0 into a WebM file (VP9 video and Opus audio) of 320x240 pixels, letterboxed, and 20 seconds long in `apps/web/public/demo/`, and SHALL write the Clips_Index.
11. WHEN the caller runs the Demo_Prepare_Script a second time with unchanged inputs, THE Demo_Prepare_Script SHALL produce the same set of files and the same Clips_Index content.
12. IF ffmpeg, the curated manifest, or a curated clip file is missing, THEN THE Demo_Prepare_Script SHALL print a message that names the missing item and exit with a non-zero status.
13. THE Demo_Prepare_Script SHALL make no network request, and THE Project_Repository SHALL exclude `apps/web/public/demo/` from version control.
14. WHILE Demo_Mode is on and the Clips_Index loads, THE Videophone_App SHALL list every Demo_Clip by title in a Demo Clip submenu of the File menu, with the remote clip selected as nasa-apollo13-splashdown by default.
15. WHILE Demo_Mode is on and the Clips_Index loads, THE Videophone_App SHALL play the selected remote Demo_Clip in the remote video window and the restored window, and SHALL play nasa-apollo11-prelaunch in the local video window, or the next clip in the Clips_Index when the selected remote clip is nasa-apollo11-prelaunch.
16. WHILE a Demo_Clip is playing, THE Videophone_App SHALL show the attribution_text of each playing Demo_Clip in a Demo Clip Info window opened from the File > Demo Clip submenu.
17. WHILE a Demo_Clip is the remote clip, THE Videophone_App SHALL show the remote Demo_Clip in the remote authentic window only after the frames pass through the Color_Mode and frame rate cap of the current transmission settings, and SHALL show in the restored window the delayed result of a local sharpening and smoothing filter applied to the degraded frame, delivered through the restoration controller with the DemoRestorationClient and the DemoClock.
18. WHILE a Demo_Clip is the remote clip, THE Videophone_App SHALL play the audio of that clip through the LPC-10 vocoder as the authentic voice, SHALL use the original clip audio as the restored voice, and SHALL start with the speaker muted.
19. IF the Clips_Index is missing, cannot be parsed, or a Demo_Clip file fails to load, THEN THE Videophone_App SHALL show the animated test pattern in the video windows and SHALL show the Demo Clip menu items as disabled with the accessible description "Run pnpm demo:prepare".
20. WHILE Demo_Mode is on, THE Videophone_App SHALL load Demo_Clip files and the Clips_Index only from the same origin and SHALL make no request to the Signaling_Server, to the Restoration_Proxy restore routes, or to the ICE route.
21. THE Project_Repository SHALL keep the screenshot baselines of the Playwright tests on the animated test pattern, and SHALL run the Playwright clip test only when `apps/web/public/demo/clips.json` exists.
