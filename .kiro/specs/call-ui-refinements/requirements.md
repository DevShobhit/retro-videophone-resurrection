# Requirements Document

## Introduction

This feature refines the call experience of the Videophone_App. It adds a video file as an alternative local media source, makes the remote video window exist only while a call is active, lets the caller hide and show a participant's video from the Participant_List, removes the unused Lurkers controls, simplifies the Phone_Book, and gives the Halloween_Theme its own pixel-sprite artwork.

This spec extends the product spec in `.kiro/specs/retro-videophone-resurrection/requirements.md`. Where a requirement below states that it supersedes an existing criterion, the new criterion replaces that criterion for the Videophone_App, and the product spec requirements.md SHALL be read with the replacement applied. Each requirement lists the criteria it supersedes in its last acceptance criterion. The workspace UI rules in `.kiro/steering/ui.md` are the third source of record and are updated by Requirement 8.

Terms that this document does not define keep the meaning given in the Glossary of the product spec (for example Videophone_App, Mac_Window, Menu_Bar, Desktop_Area, Participant_List, Audio_Panel, Local_Window, Phone_Book, Demo_Mode, Demo_Data, Classic_Theme, Halloween_Theme, Active_Theme, Authentic_Signal, Restored_Signal, Restored_Window, View_Mode, LPC10_Vocoder, Session, Peer_Connection, Status_Strip).

## Glossary

- **Local_Source**: The origin of the outgoing audio and video of the Videophone_App, either the Camera_Source or the Video_File_Source. The Camera_Source is the default.
- **Camera_Source**: The Local_Source that uses the camera and the microphone of the caller.
- **Video_File_Source**: The Local_Source that uses a video file chosen by the caller, with the audio track of the file in place of the microphone and the video track of the file in place of the camera.
- **Source_Message**: The visible message, shown in the Local_Window, that reports a Local_Source error or fallback.
- **Call_Active**: The state in which a Session has a connected remote participant, from the moment the Peer_Connection to that participant connects until the Session ends.
- **Remote_Window**: The video Mac_Window that shows the Authentic_Signal of the remote participant, also called the remote video window in the product spec.
- **Hidden_Participant**: A connected remote participant whose Remote_Window the caller has hidden.
- **Hide_Show_Item**: The menu item of the Participants menu that hides or shows the Remote_Window of the selected participant.
- **Video_Cell**: The cell of a Participant_List row that shows the video indicator of that participant.
- **Participant_ID**: The identifier of a participant: the identifier that a caller types in the Connect_Dialog, stores in a Phone_Book contact, and reads from the status text of the Videophone_App. The user interface calls it "Participant ID". It is validated with the Peer_ID_Rules. Internal code identifiers (for example `parsePeerId` and `peerId`) keep their names.
- **Peer_ID_Rules**: The validation rules implemented by the existing `parsePeerId` function of `@rvr/core`, which the Connect_Dialog and the Signaling_Server client use for peer identifiers.
- **Phone_Book_Store**: The IndexedDB database that holds the Phone_Book contacts, opened through the `idb` library with a schema version number.
- **Sprite**: A pixel-art image drawn from discrete 1 px cells in the colors of theme tokens and rendered with pixelated image rendering.
- **Classic_Sprite_Set**: The Sprites that the Classic_Theme uses for the application icon, the speaker button, the microphone button, the video strip icons, the dialog document icon, the close box, the zoom box, and the grow box.
- **Halloween_Sprite_Set**: The Sprites that the Halloween_Theme uses in place of the Classic_Sprite_Set for the same elements, drawn from the motifs pumpkin, bat, ghost, skull, and cauldron.
- **Sprite_Slot**: One element of the interface that shows a Sprite: the application icon in the Menu_Bar, the speaker button, the microphone button, a video strip icon, the dialog document icon, the close box, the zoom box, or the grow box.
- **Text_Button**: A button or tab that shows a text label: the Chat_Window buttons Filter, Reset, and Config; the Audio_Panel PTT tab and the Talk or Push to Talk button; the Phone_Book buttons; the dialog buttons OK, Connect, and Cancel; the buttons and tabs of the secondary panels; and every other text button outside a menu. Icon-only buttons (speaker, microphone, scroll arrows, close box, zoom box, grow box, Video_Cell), menu titles, and menu items are not Text_Buttons.
- **Button_Label**: The element inside a Text_Button that holds the label text, with a line height of 11 CSS pixels.
- **Label_Text_Box**: The bounding box of the Button_Label element of a Text_Button, in CSS pixels.
- **Inner_Edge**: The edge of the Text_Button inside its 1 px border.
- **UI_Rules_File**: The workspace steering file `.kiro/steering/ui.md`.
- **Product_Spec**: The document `.kiro/specs/retro-videophone-resurrection/requirements.md`, referenced as "PS" followed by the requirement and criterion numbers.

## Requirements

### Requirement 1: Video File as Local Source

**User Story:** As a caller, I want to send a video file instead of my camera and microphone, so that I can test and demonstrate the call with prepared media.

#### Acceptance Criteria

1. THE Menu_Bar SHALL provide the menu items "Use Video File..." and "Use Camera and Microphone" in the Edit menu, and THE Local_Window SHALL provide controls with the same names and the same effect.
2. WHEN the caller activates "Use Video File...", THE Videophone_App SHALL open the file chooser of the browser and SHALL accept any file that the browser can play as video.
3. WHEN the caller chooses a playable file, THE Videophone_App SHALL make the Video_File_Source the Local_Source.
4. WHILE the Video_File_Source is the Local_Source, THE Videophone_App SHALL read the file only inside the browser and SHALL make no network request for the file and no upload of the file.
5. WHILE the Video_File_Source is the Local_Source, THE Videophone_App SHALL send the audio track of the file in place of the microphone audio and SHALL encode that audio with the LPC10_Vocoder.
6. WHILE the Video_File_Source is the Local_Source, THE Videophone_App SHALL send the video track of the file in place of the camera video and SHALL encode that video with the frame codec using the current Color_Mode and Compression_Profile.
7. WHILE the Video_File_Source is the Local_Source, THE Videophone_App SHALL play the file in a loop until the caller activates "Use Camera and Microphone".
8. WHEN the caller activates "Use Camera and Microphone", THE Videophone_App SHALL stop the file playback, release the file, and make the Camera_Source the Local_Source.
9. WHEN the caller changes the Local_Source while no Session is active, THE Videophone_App SHALL use the new Local_Source for the next Session.
10. WHEN the caller changes the Local_Source while Call_Active, THE Videophone_App SHALL replace the outgoing audio and video tracks in the running Session, WHERE the browser supports replacing a track on an active Peer_Connection without renegotiation THE Videophone_App SHALL complete the replacement without renegotiating the Peer_Connection, and THE Videophone_App SHALL keep the Session connected.
11. WHILE the Video_File_Source is the Local_Source, THE Local_Window SHALL show the file name as the source in its title strip and SHALL show the file video in its preview.
12. IF the chosen file cannot be played by the browser, THEN THE Videophone_App SHALL keep the previous Local_Source and SHALL display a Source_Message that states the file cannot be played.
13. IF the chosen file has no audio track, THEN THE Videophone_App SHALL send the video of the file, SHALL send silence in place of microphone audio, and SHALL display a Source_Message that states the file has no audio.
14. IF the chosen file has no video track, THEN THE Videophone_App SHALL keep the previous Local_Source and SHALL display a Source_Message that states the file has no video.
15. IF playback of the Video_File_Source fails while it is the Local_Source, THEN THE Videophone_App SHALL make the Camera_Source the Local_Source and SHALL display a Source_Message that states the file stopped, and WHERE the Camera_Source is unavailable THE Videophone_App SHALL send silence and display the error of PS 7.4.
16. WHILE the Video_File_Source is the Local_Source, THE Audio_Panel microphone mute button, microphone gain slider, and PTT mode SHALL apply to the audio of the file in the same way as to microphone audio.
17. WHILE Demo_Mode is on, THE Videophone_App SHALL use the Demo_Clip and test-pattern sources of PS 30 for the local video window, SHALL disable "Use Video File..." with the accessible description "Not available in Demo Mode", and SHALL leave the Local_Source at the Camera_Source when Demo_Mode is switched off.
18. WHEN a Session ends, THE Videophone_App SHALL stop playing the Video_File_Source and release the camera and the microphone, keeping the selected file available for the next Session.
19. THE Videophone_App SHALL give each of the two Edit menu items and each of the two Local_Window controls an accessible name that states the action.
20. THE requirement SHALL supersede no criterion of the Product_Spec; it SHALL extend PS 7.1 to 7.4 (camera preview, camera off, camera switch, camera error) and PS 12.1 (microphone audio encoded as LPC-10) so that each criterion applies to the Local_Source, and SHALL extend PS 29.42 with the two Edit menu items.

### Requirement 2: Remote Window Only During a Call

**User Story:** As a caller, I want the remote video window to exist only while I am in a call, so that the desktop does not show an empty window.

#### Acceptance Criteria

1. WHEN the Videophone_App starts and no Session has Call_Active, THE Videophone_App SHALL open the Audio_Panel, the local video window, the Chat_Window, and the Participant_List, and SHALL keep the Remote_Window closed.
2. WHEN Call_Active begins, THE Videophone_App SHALL open the Remote_Window.
3. WHEN Call_Active ends, THE Videophone_App SHALL close the Remote_Window and SHALL close the Restored_Window.
4. WHEN the Remote_Window opens and the caller has no stored position of the current layout version for the Remote_Window, THE Videophone_App SHALL place the Remote_Window at 306, 36, 162, 186 in CSS pixels, given as x, y, width, height from the top left of the Desktop.
5. WHEN the Remote_Window opens and the caller has a stored position of the current layout version for the Remote_Window, THE Videophone_App SHALL place the Remote_Window at the stored position and size, moved into the Desktop_Area according to PS 21.16.
6. WHILE no Session has Call_Active, THE Videophone_App SHALL keep the Restored_Window closed, SHALL treat View_Mode as Authentic_Only, and SHALL disable the view mode items Side_By_Side and Restored_Only and the Participants menu item for the Restored_Window with the accessible description "Available during a call", and SHALL offer no menu item that opens the Remote_Window.
7. WHILE Call_Active, THE Videophone_App SHALL apply View_Mode as defined in PS 29.20 to 29.23.
8. WHEN Call_Active ends, THE Videophone_App SHALL reset View_Mode to Authentic_Only.
9. THE Videophone_App SHALL title the Remote_Window with the display name of the connected participant, else with the Participant_ID of that participant, else with "CU-SeeMe User", and SHALL use "CU-SeeMe User" only for a connected participant that has neither a display name nor a peer identifier.
10. WHEN the caller activates the close box of the Remote_Window while Call_Active, THE Videophone_App SHALL hide the Remote_Window without ending the Session and SHALL offer the Participants menu item that shows the Remote_Window again, as PS 21.12 requires.
11. WHILE Demo_Mode is on, THE Videophone_App SHALL treat the fictional Demo_Data participant as Call_Active so that the Remote_Window is open and the screenshot baselines show it at 306, 36, 162, 186.
12. THE requirement SHALL supersede PS 21.11 (the remote video window opens on first start), PS 21.15 (the remote video window is one of the five default windows opened at first start; the rectangle 306, 36, 162, 186 remains valid and applies when the window opens), PS 21.20 and PS 29.12 (the five default windows and their non-overlap at a viewport of 766 by 403 or more; the rule applies to the four windows open at start and to the Remote_Window when it opens), PS 29.13 (the fallback title "CU-SeeMe User" for the remote video window, narrowed by criterion 9), and the sentence "Five windows open by default" in the UI_Rules_File, and SHALL restrict PS 29.20 to 29.23 and PS 18.5 to the state Call_Active.

### Requirement 3: Hide and Show a Participant's Video

**User Story:** As a caller, I want to hide and show a participant's video from the Participant List, so that I can remove a picture from the screen while still hearing the participant.

#### Acceptance Criteria

1. WHEN the caller activates the Video_Cell of a Participant_List row, THE Videophone_App SHALL toggle the Remote_Window of that participant between hidden and shown.
2. WHEN the caller selects a participant row and activates the Hide_Show_Item, THE Videophone_App SHALL toggle the Remote_Window of that participant between hidden and shown.
3. THE Participants menu SHALL show the Hide_Show_Item with the label "Hide Video" while the selected participant's Remote_Window is shown and with the label "Show Video" while it is hidden.
4. WHEN a participant becomes a Hidden_Participant, THE Participant_List SHALL move the row of that participant from the group "Visible Users" to the group "Hidden Users", and WHEN the participant is shown again, THE Participant_List SHALL move the row back to "Visible Users".
5. THE Participant_List SHALL show the group headings in the form "Visible Users (N)" and "Hidden Users (M)", where N is the number of connected participants whose video is shown and M is the number of Hidden_Participants, and SHALL update both counts within 200 ms of each change.
6. THE Participant_List SHALL show the footer with the total number of connected participants, counting Visible Users and Hidden Users, in the form "N participants", with "1 participant" for a total of 1, and SHALL keep the footer unchanged when a participant is hidden or shown.
7. WHEN a participant becomes a Hidden_Participant, THE Videophone_App SHALL close the Remote_Window of that participant and the Restored_Window of that participant, and SHALL stop decoding and rendering the remote video of that participant.
8. WHILE a participant is a Hidden_Participant, THE Videophone_App SHALL continue to receive, decode, and play the audio of that participant, and SHALL continue to show the audio indicator of that participant in the Participant_List.
9. WHEN a Hidden_Participant is shown again, THE Videophone_App SHALL open the Remote_Window at its stored position and SHALL resume decoding and rendering the remote video.
10. WHEN Call_Active ends, THE Videophone_App SHALL clear every hidden state, and WHEN the application restarts, THE Videophone_App SHALL show every participant as visible, so that the hidden state is not persisted in localStorage, IndexedDB, or any other store.
11. WHEN the caller activates the close box of the Remote_Window, THE Videophone_App SHALL make that participant a Hidden_Participant so that the Participant_List and the Remote_Window agree.
12. THE Video_Cell and the Hide_Show_Item SHALL be reachable and operable with the keyboard, SHALL show the focus indicator of PS 21.10, and SHALL activate on Enter and Space.
13. THE Video_Cell SHALL have an accessible name that states the action and the participant, in the form "Hide video of <name>" while the video is shown and "Show video of <name>" while the video is hidden, where <name> follows the title rule of Requirement 2 criterion 9.
14. WHILE Demo_Mode is on, THE Videophone_App SHALL apply this requirement to the fictional Demo_Data participants without a network request.
15. WHEN View_Mode changes while a participant is a Hidden_Participant, THE Videophone_App SHALL keep the Remote_Window and the Restored_Window of that participant closed and SHALL keep that participant hidden until the caller shows the participant again.
16. THE requirement SHALL supersede PS 29.24 in its statements that N is the number of connected participants and that "Hidden Users (0)" is shown in v1, and PS 29.25 only in that the total counts Visible Users and Hidden Users, and SHALL supersede the statement "Hidden Users and Lurkers = 0 in v1" in the UI_Rules_File.
17. WHEN a Hidden_Participant is shown again, THE Videophone_App SHALL discard the video frames of that participant until a keyframe has been decoded, SHALL send one keyframe-request control message, which carries no user data, to the far end over the existing call data channel without renegotiating the Peer_Connection, and SHALL show the picture within one frame interval of the far end (at most 1 s at the 1 fps minimum), THE far end SHALL encode its next video frame as a keyframe, and THE Videophone_App SHALL keep at most one keyframe request outstanding, sending a new request only after a keyframe has been decoded or 2 s have passed since the previous request, so that repeated hiding and showing never floods the far end. A far end that ignores the message leaves the picture waiting until its next settings-change keyframe, which is accepted. WHILE Demo_Mode is on, THE Videophone_App SHALL send no keyframe request.

### Requirement 4: Removal of Lurkers

**User Story:** As a caller, I want the interface without the Lurkers controls, so that it shows no function that v1 does not provide.

#### Acceptance Criteria

1. THE Participant_List SHALL show the groups "Visible Users" and "Hidden Users" and SHALL show no "Lurkers" group.
2. THE Audio_Panel SHALL show no Lurkers tab and no next-tab arrow (">"), and SHALL show the PTT tab.
3. THE Videophone_App SHALL keep the PTT tab, PTT mode, and the Push to Talk button unchanged.
4. WHEN the Audio_Panel hides the Lurkers tab and the next-tab arrow, THE Audio_Panel SHALL keep its default size 96 by 222 CSS pixels and SHALL lay out the remaining controls without an empty area where the removed controls were.
5. THE Videophone_App SHALL contain no accessible name or accessible description "Lurkers" in any window, menu, or dialog.
6. THE requirement SHALL supersede PS 29.24 in its statement that "Lurkers (0)" is shown, PS 29.36 (Lurkers tab and next-tab arrow disabled), the term Lurkers in the Participant_List definition and the Audio_Panel definition of the Product_Spec Glossary, and the Lurkers statements in the UI_Rules_File ("Lurkers tab and > are disabled in v1", "Hidden Users and Lurkers = 0 in v1").

### Requirement 5: Simplified Phone Book

**User Story:** As a caller, I want a phone book with only the fields that matter, so that I can save a contact with a name and a participant identifier.

#### Acceptance Criteria

1. THE Phone_Book SHALL store each contact with a name and a Participant_ID and SHALL show in the Nickname group the fields "Name" and "Participant ID" only.
2. THE Phone_Book SHALL show no Conference ID field, no Password field, no Send Video control, and no Receive Video control.
3. WHEN the caller adds or edits a contact, THE Phone_Book SHALL validate the Participant_ID with the Peer_ID_Rules and SHALL store the contact in the Phone_Book_Store only when the Participant_ID is valid.
4. IF the caller adds or edits a contact with an empty name or an empty Participant_ID, THEN THE Phone_Book SHALL reject the entry and display a validation message.
5. IF the caller adds or edits a contact with a Participant_ID that the Peer_ID_Rules reject, THEN THE Phone_Book SHALL reject the entry and display a validation message that names the Participant ID field.
6. IF the caller adds a contact whose Participant_ID matches an existing contact, THEN THE Phone_Book SHALL reject the entry and display a duplicate message.
7. WHEN the Videophone_App opens the Phone_Book_Store and finds a store of an older schema version, THE Videophone_App SHALL raise the schema version and SHALL migrate each existing contact by copying the stored `address` value to the `participantId` value, keeping the name and every other identifying value of the contact.
8. WHEN the migration of criterion 7 completes, THE Phone_Book SHALL list the same number of contacts, with the same names and the same Participant_ID values, as before the migration, and SHALL contain no `address`, Conference ID, Password, Send Video, or Receive Video value.
9. IF a migrated contact has an address value that the Peer_ID_Rules reject, THEN THE Videophone_App SHALL keep that contact with its value unchanged in the Phone_Book, SHALL show that contact in the list, and SHALL require a valid Participant_ID before the caller can call that contact.
10. WHEN the caller selects a contact and activates Call, THE Videophone_App SHALL initiate a call to the Participant_ID of that contact.
11. THE Phone_Book SHALL keep the Directory Services button, the New, Remove, and Edit buttons, the Call, Close, and Help buttons, and the contact list, in the layout of PS 29.40 with the removed fields omitted, and SHALL keep the Directory Services button and the Help button disabled with the accessible description "Not available in this version".
12. WHILE Demo_Mode is on, THE Phone_Book SHALL list Demo_Data entries that use the fields Name and Participant ID with fictional identifiers that satisfy the Peer_ID_Rules, SHALL keep those entries separate from the Phone_Book_Store, and SHALL write no Demo_Data to the Phone_Book_Store.
13. THE Playwright tests of the Phone_Book SHALL use the label "Participant ID" in place of the label "Address".
14. THE requirement SHALL supersede PS 19.1, PS 19.5, and PS 19.6 (each in its use of "address", replaced by Participant_ID), PS 29.40 (the field list of the Nickname group), PS 29.41 (the Send Video, Receive Video, Conference ID, and Password controls), PS 30.5 and PS 30.6 only in the shape of the Demo_Data Phone_Book entries, and the Phone Book statements in the UI_Rules_File.

### Requirement 6: Halloween Sprite Artwork

**User Story:** As a caller, I want the Halloween theme to change the icons as well as the colors, so that the seasonal theme looks different and stays usable.

#### Acceptance Criteria

1. THE Videophone_App SHALL provide a Halloween_Sprite_Set that draws the Sprite of each Sprite_Slot with one of the motifs pumpkin, bat, ghost, skull, and cauldron, and SHALL use each of the five motifs in at least one Sprite_Slot.
2. WHILE the Halloween_Theme is the Active_Theme, THE Videophone_App SHALL render the application icon in the Menu_Bar, the speaker button, the microphone button, the video strip icons, the dialog document icon of the Reflector_Message_Dialog, the close box, the zoom box, and the grow box from the Halloween_Sprite_Set.
3. WHILE the Classic_Theme is the Active_Theme, THE Videophone_App SHALL render every Sprite_Slot from the Classic_Sprite_Set, unchanged from the Sprites defined by the Product_Spec.
4. THE Videophone_App SHALL draw each Halloween_Sprite at the same width and height in CSS pixels as the Classic_Sprite of the same Sprite_Slot, including 11 by 11 for the close box and the zoom box and 15 by 15 for the grow box.
5. THE Videophone_App SHALL draw each Halloween_Sprite from theme tokens defined in `packages/core/src/theme.ts`, with no hex color value in a component, and without blur, alpha transparency, gradients, or fractional pixels.
6. THE Videophone_App SHALL render each Halloween_Sprite with pixelated image rendering as required by PS 29.3.
7. WHEN the caller switches the Active_Theme, THE Videophone_App SHALL change only color tokens and Sprite artwork, and SHALL keep every window position, window size, control size, and control position unchanged, as PS 21.7 requires.
8. WHILE the Halloween_Theme is the Active_Theme, THE Videophone_App SHALL provide text contrast of at least 4.5:1 for every foreground and background pair listed in TEXT_PAIRS, and SHALL show a focus indicator of 2 px that has a contrast ratio of at least 3:1 against its background on every keyboard-focusable control, including controls that show a Halloween_Sprite.
9. WHERE a Sprite_Slot conveys state, such as the speaker button muted state, THE Halloween_Sprite SHALL show that state with a visible difference between the on and off Sprites that does not depend on color alone.
10. THE Videophone_App SHALL keep the accessible name and accessible description of every control that shows a Halloween_Sprite identical to those of the Classic_Sprite of the same control.
11. THE Playwright screenshot baselines SHALL include the Halloween_Theme with the Halloween_Sprite_Set in Demo_Mode.
12. THE requirement SHALL supersede the statement in the Halloween_Theme glossary entry that the Halloween_Theme "changes color tokens only", the part of PS 21.9 that requires the same window chrome in both themes (replaced by the same geometry in both themes and Sprite artwork that may differ), the part of PS 29.45 that fixes the close box, zoom box, and grow box glyph to the nested-squares glyph (applies to the Classic_Theme only), and decision 1 of the UI_Rules_File ("changes tokens only, never geometry"), which becomes "tokens and sprite artwork, never geometry".

### Requirement 7: Media Path, Demo Mode, and Test Invariants

**User Story:** As a developer, I want the existing guarantees of the product to hold for these refinements, so that the changes cause no regression in call quality, privacy, or tests.

#### Acceptance Criteria

1. THE Videophone_App SHALL send the Authentic_Signal from every Local_Source without delay caused by restoration work, as the product rule on the authentic path requires.
2. WHILE the Local_Source changes, a Hidden_Participant is hidden or shown, or the Remote_Window opens or closes, THE Videophone_App SHALL keep the Authentic_Signal audio and video of the Session running and SHALL run no restoration request on the path of the Authentic_Signal.
3. WHILE Demo_Mode is on, THE Videophone_App SHALL make no network request for any feature in this spec, including the Video_File_Source, the hide and show of participants, and the Phone_Book migration, and SHALL write nothing to IndexedDB.
4. WHILE the Video_File_Source is the Local_Source, THE Videophone_App SHALL make no request to the Restoration_Proxy that carries the file in a form other than the sampled frames and Audio_Clips that PS 13 defines for the Authentic_Signal.
5. THE Project_Repository SHALL provide automated tests for criteria 4 to 8 of Requirement 1, criteria 1 to 9 of Requirement 2, criteria 4 to 10 and 15 of Requirement 3, criteria 7 to 9 of Requirement 5, criteria 2 to 4 of Requirement 6, criteria 1 to 5 of Requirement 9, and criteria 1 to 6 of Requirement 10, and SHALL run property tests with at least 100 iterations for the hidden-state counts of Requirement 3, the migration of Requirement 5, the Sprite dimensions of Requirement 6, and the Text_Button padding rule of Requirement 10.
6. THE Project_Repository SHALL regenerate the Playwright screenshot baselines in `apps/web/e2e/__screenshots__/` only by running Playwright and SHALL NOT edit a baseline file by hand.
7. THE Videophone_App SHALL show no IP address of any participant in any window, dialog, or title, as PS 29.55 requires.

### Requirement 8: Update of the UI Rules File

**User Story:** As a maintainer, I want the workspace UI rules to match the product, so that later changes follow the current design.

#### Acceptance Criteria

1. WHEN this spec is implemented, THE Project_Repository SHALL update the UI_Rules_File so that the sections "Decisions", "Windows and layout", "Menus", "Behaviour rules", "Visual language", and "Verification" state the rules of Requirements 1 to 7, 9, and 10.
2. THE UI_Rules_File SHALL state that the remote video window opens when a call connects and closes when the call ends, that the default rectangle 306, 36, 162, 186 applies when it opens, and that four windows open at start.
3. THE UI_Rules_File SHALL state in the Menus section the Edit menu items "Use Video File..." and "Use Camera and Microphone" and the Participants menu Hide Video and Show Video item.
4. THE UI_Rules_File SHALL state that the Participant_List has the groups Visible Users and Hidden Users and no Lurkers group, and that the Audio_Panel has the PTT tab and no Lurkers tab or next-tab arrow.
5. THE UI_Rules_File SHALL state that the Phone_Book fields are Name and Participant ID.
6. THE UI_Rules_File SHALL state that the Halloween_Theme differs from the Classic_Theme in tokens and sprite artwork and never in geometry, and SHALL keep the rules for contrast of at least 4.5:1 and a visible 2 px focus in both themes.
7. THE UI_Rules_File SHALL record each change with the date of approval and the identifier of this spec, `call-ui-refinements`, in its change record.
8. THE Project_Repository SHALL apply the update to the UI_Rules_File in the same change set as the implementation of the requirement that the update describes.
9. THE UI_Rules_File SHALL use "Participant ID" in place of "peer id" for the user-facing identifier, including the Connect dialog description and the title rule of decision 5.
10. THE UI_Rules_File SHALL state in its Visual language section that every Text_Button has 2 px horizontal and 1 px vertical padding inside its 1 px border, grows to fit its label, and has the reference widths (Filter 35 px, Reset 36 px, Config 38 px) and the height of 13 px as minimums, and SHALL state in its Verification section the geometry assertion of Requirement 10 criterion 4.
11. THE requirement SHALL supersede the corresponding statements of the UI_Rules_File that Requirements 2 to 6, 9, and 10 list as superseded.

### Requirement 9: Participant ID Wording

**User Story:** As a caller, I want one consistent name for the identifier of a person, so that I know what to type, what to share, and what to look for.

#### Acceptance Criteria

1. THE Connect_Dialog SHALL label its text field "Participant ID of the other person:".
2. THE Videophone_App SHALL show the status text of its own identifier as "Your Participant ID:" followed by the identifier.
3. THE Videophone_App SHALL use the term "Participant ID" in place of "peer id", "Peer id", "address", and "Address" in every visible string, accessible name, accessible description, validation message, and error message that refers to the identifier of a person.
4. IF the caller enters an identifier that the Peer_ID_Rules reject in the Connect_Dialog, THEN THE Connect_Dialog SHALL display an error message that names "Participant ID".
5. THE Project_Repository SHALL update every unit test and Playwright test that matches one of the replaced strings, using "Participant ID" as the matched text, and the Playwright tests SHALL keep reading the own identifier from the status header.
6. THE requirement SHALL supersede the Connect_Dialog label "Peer id of the other person:", the status text "Your address:", the Connect_Dialog error message that contains "peer id", and the phrase "peer id" in the Connect dialog rule and in decision 5 of the UI_Rules_File.

### Requirement 10: Text Button Padding

**User Story:** As a caller, I want the text on every button to stay clear of the button edges, so that labels are easy to read in the pixel font.

#### Acceptance Criteria

1. THE Videophone_App SHALL render every Text_Button label with the RvrChicago font at 16 px CSS.
2. THE Videophone_App SHALL give every Text_Button a padding of 2 px on the left and right and 1 px on the top and bottom, inside its 1 px border, in both themes.
3. THE Videophone_App SHALL size every Text_Button to fit its label, with a minimum width of 35 px for Filter, 36 px for Reset, 38 px for Config, and a minimum height of 13 px for every Text_Button.
4. WHEN a Text_Button is visible, THE Videophone_App SHALL keep the Label_Text_Box at least 2 px from the left and right Inner_Edge and at least 1 px from the top and bottom Inner_Edge, in the Classic_Theme and the Halloween_Theme, at the viewport sizes 1280 by 800 and 640 by 400.
5. WHILE a Text_Button is pressed, THE Videophone_App SHALL shift the Button_Label 1 px down and 1 px right inside the padding, SHALL keep the size of the Text_Button unchanged, and SHALL keep the Label_Text_Box inside the Inner_Edge.
6. WHEN Text_Buttons grow to fit their labels, THE Videophone_App SHALL keep every control of the Chat_Window, the Audio_Panel, the Phone_Book, the dialogs, and the secondary panels inside its window without overlap or clipping, SHALL keep the default window rectangles of the PS 21 table unchanged, and SHALL keep the Audio_Panel at 96 px wide with the PTT tab alone on its tab row and the Talk or Push to Talk label inside its button.
7. THE requirement SHALL supersede the statement of the UI_Rules_File Visual language section that text buttons are 13 px high with fixed widths of 35, 36, and 38 px (the heights and widths become minimums), and the statement that widths come from the reference measurements with centred text (the label is centred inside the padding), and SHALL supersede the fixed button width and height criteria of the Product_Spec to the same extent.
