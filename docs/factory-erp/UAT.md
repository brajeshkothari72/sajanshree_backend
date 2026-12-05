# Factory ERP - Manual UAT (non-developer, on a phone)

Tick a box only after you have seen it with your own eyes. Phase 0 has not been tried on a real phone yet.

## Phase 0

Setup (a developer does this once): deploy a **test** copy of the website built with `VITE_FACTORY_ENABLED=true` and give you its address, written below as `https://TEST-ADDRESS`. The normal website stays as it is.

### A. The normal website is unchanged
- [ ] 1. Open the normal website, log in with your usual account. It works as before.
- [ ] 2. On the login page there is **no** "Register" or "Don't have an account?" line.
- [ ] 3. Open `https://NORMAL-ADDRESS/floor`. You see a blank page (nothing), not an error.

### B. The Factory pages (test copy only)
- [ ] 4. On your phone open `https://TEST-ADDRESS/floor`. The title is in Hindi ("फैक्ट्री फ्लोर") and there are two big buttons, "हिन्दी" and "English".
- [ ] 5. Tap "English". The title changes to "Factory floor".
- [ ] 6. Close the page, open it again. It is still in English.
- [ ] 7. Tap "हिन्दी". Look closely: no Hindi letter is cut off at the top or bottom.
- [ ] 8. Both buttons are easy to hit with your thumb.
- [ ] 9. Open `https://TEST-ADDRESS/me`. The title says "मेरा काम" / "My work".
- [ ] 10. In Chrome's menu choose "Add to Home screen" (or "Install app"). An icon with a white "F" appears on the home screen.

### C. Bad network
- [ ] 11. Open `/floor` twice with the signal on. Switch the phone to airplane mode. Open the icon from the home screen. The page still opens and the language buttons work.

### D. Who can create accounts (a developer checks this)
- [ ] 12. Sending a "register" request with no login is refused (401), even if it asks for the Admin role.
- [ ] 13. Logged in as Admin, registering a new Staff user works. Logged in as a plain Staff user, it is refused (403).
- [ ] 14. The login reply contains `id`, `name`, `email`, `role` and no password.

Result: ______  Date: ______  Phone model: ______  Signed: ______
