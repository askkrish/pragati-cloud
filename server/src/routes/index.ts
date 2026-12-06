import type { FastifyInstance } from 'fastify';
import type { Runner, Services } from '../app.ts';
import { authRoutes } from './auth.ts';
import { communityRoutes } from './community.ts';
import { propertyRoutes } from './property.ts';
import { peopleRoutes } from './people.ts';
import { committeeRoutes } from './committees.ts';
import { approvalRoutes } from './approvals.ts';
import { recordRoutes } from './records.ts';
import { operationsRoutes } from './operations.ts';
import { workRoutes } from './work.ts';
import { assetRoutes } from './assets.ts';
import { procurementRoutes } from './procurement.ts';
import { financeRoutes } from './finance.ts';
import { financeReportRoutes } from './finance-reports.ts';
import { noticeRoutes } from './notices.ts';
import { askRoutes } from './ask.ts';
import { deliveryRoutes } from './delivery.ts';
import { searchRoutes } from './search.ts';
import { readingRoutes } from './reading.ts';
import { operatorRoutes } from './operator.ts';
import { nowRoutes } from './now.ts';
import { siteRoutes } from './site.ts';
import { gateRoutes } from './gate.ts';
import { workforceRoutes } from './workforce.ts';
import { invoiceRoutes } from './invoices.ts';
import { bookingRoutes } from './bookings.ts';
import { buyingRoutes } from './buying.ts';
import { moneyRoutes } from './money.ts';
import { scorecardRoutes } from './scorecard.ts';
import { planRoutes } from './plan.ts';
import { integrationRoutes } from './integrations.ts';
import { voiceRoutes } from './voice.ts';

export async function registerRoutes(app: FastifyInstance, run: Runner, svc: Services) {
  for (const r of [authRoutes, communityRoutes, propertyRoutes, peopleRoutes, committeeRoutes, approvalRoutes, recordRoutes,
    operationsRoutes, workRoutes, assetRoutes, procurementRoutes, financeRoutes, financeReportRoutes, noticeRoutes, deliveryRoutes, searchRoutes, readingRoutes, askRoutes, operatorRoutes, nowRoutes, siteRoutes, gateRoutes, workforceRoutes,
    invoiceRoutes, bookingRoutes, buyingRoutes, moneyRoutes, scorecardRoutes, planRoutes, integrationRoutes, voiceRoutes]) {
    await r(app, run, svc);
  }
}
