# Pragati Cloud on its own web address

Today the pilot answers at its Azure address (`ca-pragati-pilot-web.<…>.azurecontainerapps.io`), which opens the Riverside Commons demo. Each community is meant to live at `<community>.<domain>`, for example `riverside-commons.pragaticloud.in`, and the operator's portfolio at its own address.

The Terraform is ready: the pilot module binds any address listed in `custom_hostnames` and Azure issues and renews a free certificate for each. The production module (`modules/pragati`) does the same through Front Door, from `community_domains`.

## Steps

1. **Choose and buy the domain** (Krish). A `.in` or `.com` from any registrar (GoDaddy, Namecheap, Google Domains' successor Squarespace, or Azure App Service Domains). Short and plain is best: people will type `yourcommunity.<domain>` on a phone.
2. **Read the two DNS values** the pilot needs, after any deploy:

   ```bash
   terraform -chdir=infra/azure/envs/pilot output -json custom_domain_dns
   ```

   It prints the CNAME target (the app's Azure address) and the TXT verification value.
3. **Add two records per address** at the registrar, for example for `demo.pragaticloud.in`:

   | Type | Name | Value |
   | --- | --- | --- |
   | CNAME | `demo` | the CNAME target from step 2 |
   | TXT | `asuid.demo` | the verification value from step 2 |

   Add one pair for each community address (`riverside-commons`, `maple-court`, …). An apex address (`pragaticloud.in` itself) cannot be a CNAME; use `www` or `demo` for the landing address. Wildcards (`*.pragaticloud.in`) are not supported by Azure's free certificates, so each community is listed.
4. **Tell the pilot** in `infra/azure/envs/pilot/main.tf`:

   ```hcl
   base_domain      = "pragaticloud.in"
   custom_hostnames = ["demo.pragaticloud.in", "riverside-commons.pragaticloud.in", "maple-court.pragaticloud.in"]
   ```

   Push to `main`. The deploy binds each address; certificates take 5 to 20 minutes to issue. The demo seed registers `<slug>.<base_domain>` for each demo community, so the addresses open the right community.
5. **Check**: open each address on a phone; the browser shows a padlock and the community's sign-in page. `custom_domain_dns.bound` lists the addresses Azure has bound.

## For a client's own address

A client that wants `pragati.theirassociation.in` adds the same two records on its own domain; we add the address to `custom_hostnames` (pilot) or `community_domains` (production) and to the community's domains with `scripts/platform.ts`.

## The short address for the pilot (until a domain is bought)

The pilot also answers at **https://mpb-pragati.vercel.app**: a Vercel project (`mpb-pragati`, in Krish's Vercel account) that holds only `infra/vercel/vercel.json`, which passes every request on to the pilot's Azure address. The root needs its own rule (`/`), as `/:path*` does not match it. Sign-in, the demo chooser and every screen work through it; it opens Riverside Commons, as the Azure address does. Messages from the pilot link through it (`PRAGATI_PUBLIC_URL`). The sign-in limit per address is raised on the pilot (`PRAGATI_AUTH_RATE`), because everyone reaching it this way arrives from Vercel's addresses. To change it, deploy that one file to the project again. When a real domain is bought, follow the steps above and retire the Vercel project.
