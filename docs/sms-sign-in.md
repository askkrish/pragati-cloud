# Sign-in by text message: MSG91 and DLT

Pragati Cloud signs people in with their mobile number and a 6-digit code. The code goes out through MSG91. Indian rules (TRAI's DLT system) require the sender and the exact wording of every business SMS to be registered before any operator will deliver it. Until that is done, the pilot runs with `SMS_PROVIDER=none`: demo communities show the code on screen and real communities cannot sign in.

The code is ready: `server/src/auth/sms.ts` sends through MSG91's Flow API, treats MSG91's "200 OK with an error inside" replies as failures, gives up after 10 seconds, masks the number in logs and never logs the code or the key. `test/sms.test.ts` covers each case against a fake MSG91.

## What Krish needs to do (about 1 to 2 weeks, mostly waiting)

1. **Register the company as a "Principal Entity" on a DLT portal.** One operator's portal is enough; the registration is shared across operators (Jio TrueConnect, Airtel DLT Connect, Vodafone Idea's VILPower, BSNL). You need the company's PAN, GST certificate or certificate of incorporation, and a letter of authorisation on letterhead. The fee depends on the portal and changes: some charge nothing, some about ₹5,900 a year with GST; check on the portal. Approval takes about 3 to 7 working days.
2. **Register a sender ID (header).** Six letters, for example `PRGATI` or `PRAGTI`, category "Transactional / Service Implicit". The portal may ask for a trademark or proof that the name belongs to you; the company name or the product name on the website works.
3. **Register the content template**, category "Service Implicit" (one-time passwords). Use exactly this text, with the two variables:

   ```
   {#var#} is your sign-in code for {#var#}. It expires in 5 minutes. Do not share it with anyone. -Pragati
   ```

   Note the DLT template ID the portal gives you (a 19-digit number).
4. **Open an MSG91 account** and complete its KYC. Add the DLT entity ID, the sender ID and the template (paste the DLT template ID). In MSG91, write the template with MSG91's variable names, in the same order:

   ```
   ##otp## is your sign-in code for ##platform##. It expires in 5 minutes. Do not share it with anyone. -Pragati
   ```

   MSG91 gives the template its own ID: that is `MSG91_TEMPLATE_ID`. Buy a small SMS pack at MSG91's current price.
5. **Bind MSG91 to your entity on the DLT portal** ("PE–TM chain binding"): add MSG91's telemarketer ID (MSG91 support gives it) to your entity. Messages without this chain are dropped by the operators.
6. **Create an auth key** in MSG91 (API, Auth key). Restrict it to the server's IP addresses if MSG91 offers that for your plan.

## Switching it on

- **Production (`modules/pragati`)**: put the auth key into the installation's Key Vault as the secret `msg91-auth-key` (it is never stored in code or Terraform state), and set `msg91_template_id` (and `msg91_sender` if the MSG91 template does not carry the sender) in the environment's variables. The app runs with `SMS_PROVIDER=msg91`; it refuses to start in production if the key or the template is missing.
- **Locally**, to try it with your own phone: `SMS_PROVIDER=msg91 MSG91_AUTH_KEY=... MSG91_TEMPLATE_ID=... node --env-file=.env dist/server/main.js`, then sign in with your number at a community where you are a member.

The pilot stays on `none`: it holds made-up people only, and real sign-ins belong on the production installation that a signed client gets.

## When a code does not arrive

The person sees "The sign-in code could not be sent just now. Please try again in a minute." The server log has one line with the masked number and MSG91's reason, for example `[sms] MSG91 refused the code for 9190*****45: HTTP 200, Template not approved`. Common reasons: the template or sender is not yet approved on DLT, the MSG91 balance is empty, or the number is on the Do Not Disturb list (OTPs in the "Service Implicit" category are delivered to DND numbers; promotional ones are not).
