# WhatsApp and SMS for a community

Each community connects its own WhatsApp number and SMS sender on screen: **More, Integrations** (for whoever holds `settings.manage`, normally the administrator). Nothing is set in code or in Azure. Keys and tokens are stored encrypted with a key derived from `PRAGATI_SECRET` and are shown afterwards only by their last four characters. Every change is in the activity log, without the key.

The same screen holds the community's **Claude key** for Ask Pragathi and document reading ([console.anthropic.com](https://console.anthropic.com), API keys). The community is then billed by Anthropic for what it uses; without its own key, the installation's key is used, if there is one.

## What sends a message

| Event | Who gets it | Values in the template, in order |
| --- | --- | --- |
| A visitor is waiting at the gate for a home | The people of that home | visitor, home, link |
| A notice is published | Everyone the notice is for (its audience and place) | community, title, link |
| A request is done | The person who raised it | request number, title, link to rate it |
| The site manager posts the daily update | The committee | community, day, link |
| A poll opens | Everyone the poll is for | community, question, link |

For each event the administrator chooses WhatsApp, SMS or "Don't send". Everything still shows in the app. Each person can stop these messages for themselves under **Your account** (sign-in codes always go). Messages are written to an outbox in the same database change as the event, sent straight after it is saved, retried twice a minute apart if the provider cannot be reached, and listed under **Messages sent** with their outcome; phone numbers there are masked.

Demo communities hold made-up people whose numbers may belong to someone real, so a demo community sends nothing until a **test number** is given, and then sends every message to that one number only.

## WhatsApp (Meta's WhatsApp Cloud API)

What you need, once (about a week, mostly Meta's reviews):

1. A **Meta Business account** for the company, verified (business verification in Meta Business settings).
2. A **WhatsApp Business Account** with a phone number that is not already on the WhatsApp app. Note its **Phone number ID** (WhatsApp Manager, Phone numbers): a long number.
3. A **system user** in Business settings with the `whatsapp_business_messaging` and `whatsapp_business_management` permissions on that account, and a **permanent token** for it. Paste the token into Integrations; it is never shown again.
4. **Message templates** in WhatsApp Manager, category *Utility*, one per event you switch on, with the values above as `{{1}}`, `{{2}}`, `{{3}}`. For example, the notice:

   ```
   New notice from {{1}}: {{2}}. Read it here: {{3}}
   ```

   Give each template's name in Integrations ("Template name for each message") and its language code (`en`, `en_US` or `ta`, as approved).
5. For sign-in codes by WhatsApp, an **Authentication** template with a copy-code button; give its name as the sign-in code template. Leave it empty to keep codes on SMS.

Then: tick "Send messages by WhatsApp", save, press **Check the connection** (it reads the number's name and quality rating from Meta), send a **test message** to your own number, and choose WhatsApp for the events you want.

Meta charges per conversation; utility and authentication messages in India cost a few paise to a rupee each at Meta's current rates. Meta blocks a number whose messages are often reported, so send only what people expect.

## SMS (MSG91)

The DLT registration in [sms-sign-in.md](sms-sign-in.md) applies (principal entity, sender ID, a template per message). For a community's own SMS:

1. Register on DLT a template per event, in the "Service Implicit" category, with `{#var#}` for each value in the order above.
2. In MSG91, add each template with `##var1##`, `##var2##`, `##var3##` in the same order, and note MSG91's template ID for each.
3. In Integrations: the auth key, the sender ID (six capital letters), the sign-in code template ID (with `##otp##` and `##platform##`, as in sms-sign-in.md; leave empty to use the installation's sender) and the template ID for each message.

Each value is cut to 30 characters, the DLT limit for a variable.

## When a message does not arrive

The log under **Messages sent** gives the provider's reason, for example "Template name does not exist in the translation" (the template's name or language differs from what WhatsApp Manager approved), "(#131030) Recipient phone number not in allowed list" (a test number on Meta's sandbox; add it in WhatsApp Manager), "MSG91: Template not approved" (DLT), or "could not be reached (no answer within 10 seconds)".

## For developers

`server/src/services/messaging.ts` (events, outbox, senders, the one-minute sweep), `server/src/services/secrets.ts` (AES-256-GCM with a key from HKDF of `PRAGATI_SECRET`), `server/src/routes/integrations.ts` (the screen's API), `test/voice.test.ts` (keys never returned, audience and opt-out, demo test number, provider errors). Changing `PRAGATI_SECRET` makes saved keys unreadable: the administrator pastes them again.
