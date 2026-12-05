import { config } from '../config.ts';
import { AppError } from '../errors.ts';

export interface SmsSender {
  sendOtp(phoneE164: string, code: string, platformName: string): Promise<void>;
}

// Development: prints the code to the server log.
class ConsoleSms implements SmsSender {
  async sendOtp(phone: string, code: string, platformName: string) {
    console.log(`[sms] ${platformName} sign-in code for ${phone.slice(0, 5)}*****${phone.slice(-2)}: ${code}`);
  }
}

const NOT_SENT = 'The sign-in code could not be sent just now. Please try again in a minute.';

// MSG91's Flow API (v5). Indian SMS needs a DLT-registered sender and template: MSG91_TEMPLATE_ID is
// MSG91's ID for that template, which carries the DLT template ID and sender inside MSG91. The
// template's variables are ##otp## (the code) and ##platform## (the community's platform name); see
// docs/sms-sign-in.md. MSG91 answers 200 with {"type":"error"} for many failures (a wrong template,
// no balance, a blocked number), so the body is checked, not just the status. The key is sent only
// in the authkey header and never appears in logs or errors.
export class Msg91Sms implements SmsSender {
  constructor(private o: { authKey: string; templateId: string; sender?: string; url?: string; timeoutMs?: number;
    fetch?: typeof fetch; log?: (line: string) => void } = { authKey: config.sms.msg91AuthKey, templateId: config.sms.msg91TemplateId,
    sender: config.sms.msg91Sender || undefined }) {}

  async sendOtp(phone: string, code: string, platformName: string) {
    const log = this.o.log ?? ((l: string) => console.error(l));
    const to = phone.replace(/^\+/, '');
    if (!/^\d{11,15}$/.test(to)) throw new AppError(400, 'Enter a mobile number with its country code.', 'invalid');
    const masked = `${to.slice(0, 4)}*****${to.slice(-2)}`;
    let res: Response;
    try {
      res = await (this.o.fetch ?? fetch)(this.o.url ?? 'https://control.msg91.com/api/v5/flow', {
        method: 'POST',
        headers: { authkey: this.o.authKey, accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ template_id: this.o.templateId, short_url: '0', ...(this.o.sender ? { sender: this.o.sender } : {}),
          recipients: [{ mobiles: to, otp: code, platform: platformName.slice(0, 30) }] }),
        signal: AbortSignal.timeout(this.o.timeoutMs ?? 10_000),
      });
    } catch (e) {
      log(`[sms] MSG91 could not be reached for ${masked}: ${(e as Error).name}`);
      throw new AppError(502, NOT_SENT, 'sms_failed');
    }
    const body = await res.json().catch(() => null) as { type?: string; message?: string } | null;
    if (!res.ok || body?.type !== 'success') {
      log(`[sms] MSG91 refused the code for ${masked}: HTTP ${res.status}, ${String(body?.message ?? 'no message').slice(0, 200)}`);
      throw new AppError(502, NOT_SENT, 'sms_failed');
    }
  }
}

// Until SMS is set up, real communities cannot sign in; demo communities show the code on screen.
class NoSms implements SmsSender {
  async sendOtp(): Promise<void> {
    throw new AppError(503, 'Sign-in by SMS is not switched on yet for this community. Please contact the association office.', 'sms_off');
  }
}

export function createSms(): SmsSender {
  if (config.sms.provider === 'msg91') return new Msg91Sms();
  if (config.sms.provider === 'none') return new NoSms();
  return new ConsoleSms();
}
