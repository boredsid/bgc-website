import { handleLookupPhone } from './lookup-phone';
import { handleReplayPassCheck } from './replay-pass-check';
import { handleRegister } from './register';
import { handleEventSpots } from './event-spots';
import { handleGuildPurchase } from './guild-purchase';
import { handleLead } from './lead';
import { handleDdSubmit } from './dd-submit';
import { handleCorporateEnquiry } from './corporate-enquiry';
import { handleWaitlist } from './waitlist';
import { handleGuildStatus } from './guild-status';
import { handleGuildPlans } from './guild-plans-public';
import {
  handleEventPhotos,
  handleEventPhotosFolder,
  handleEventPhotoImage,
  handleGooglePhotosAlbum,
  handleGooglePhotoImage,
  handleDriveCover,
  handleGooglePhotosCover,
} from './event-photos';
import { handleGetLeaderboard, handleGetTournamentLeaderboard } from './leaderboard';
import { handleQuizLeaderboard } from './quiz/leaderboard';
import { handleCancelRegistration, handleCancelGuildMembership } from './cancel';
import { handlePartialCancelPreview, handlePartialCancelSeats } from './partial-cancel';
import {
  handleCancelPaymentHold,
  handleGetPaymentConfig,
  handleGetPaymentOrder,
  handlePaymentCallback,
  handleVerifyPayment,
} from './payments';
import { handleRazorpayWebhook } from './webhooks/razorpay';
import { handleInstagramVerify, handleInstagramWebhook } from './instagram/webhook';
import { handleInstagramCallback } from './instagram/oauth';
import { runInstagramDailyJobs, sweepInstagram } from './instagram/process';
import {
  handleAdminCreatePaymentLink,
  handleAdminForceConfirmPayment,
  handleAdminGetPayment,
  handleAdminListPayments,
  handleAdminRazorpayOverview,
  handleAdminReconcileOrder,
  handleAdminRefundPayment,
  handleAdminSyncSettlements,
} from './admin/payments';
import {
  handleCancelManualPaymentLink,
  handleCreateManualPaymentLink,
  handleListManualPaymentLinks,
  handleReconcileManualPaymentLink,
} from './admin/payment-links';
import {
  reconcileStaleOrders,
  releaseExpiredPaymentHolds,
  syncRecentSettlements,
} from './payment-holds';
import { getSupabase } from './supabase';
import { verifyAccessJwt } from './access-auth';
import { handleMcp } from './mcp/protocol';
import { ALL_TOOLS } from './mcp/tools';
import { handleListEvents, handleGetEvent, handleCreateEvent, handleUpdateEvent, handleDeleteEvent } from './admin/events';
import {
  handleListGames,
  handleGetGame,
  handleCreateGame,
  handleUpdateGame,
  handleOwnersSummary,
  handleBggSearch,
  handleBggLookup,
} from './admin/games';
import { handleListRegistrations, handleGetRegistration, handleUpdateRegistration } from './admin/registrations';
import { handleExportRegistrations } from './admin/export-registrations';
import { handleExportGuildMembers } from './admin/export-guild';
import { handleExportGames } from './admin/export-games';
import { handleAdminLookupPhone } from './admin/lookup-phone';
import { handleManualRegister } from './admin/register-manual';
import { handleListGuildMembers, handleGetGuildMember, handleCreateGuildMember, handleUpdateGuildMember } from './admin/guild-members';
import { handleListGuildPlans, handleUpdateGuildPlan, handleSetGuildPlanOnSale, handleDeleteGuildPlan } from './admin/guild-plans';
import { handleListGuildPromos, handleCreateGuildPromo, handleUpdateGuildPromo, handleDeleteGuildPromo } from './admin/guild-promos';
import { handleListLeads, handleUpdateLead, handleExportLeads } from './admin/leads';
import {
  handleListPromos,
  handleCreatePromo,
  handleUpdatePromo,
  handleDeletePromo,
} from './admin/promos';
import {
  handleCreateUser,
  handleGetUser,
  handleUpdateUser,
  handleListUsers,
  handleAdjustUserCredits,
} from './admin/users';
import {
  handleListCommunityHosts,
  handleCreateCommunityHost,
  handleSetCommunityHost,
} from './admin/community-hosts';
import {
  handleListCorporateEvents,
  handleCreateCorporateEvent,
  handleUpdateCorporateEvent,
  handleDeleteCorporateEvent,
  handleUploadCorporateLogo,
} from './admin/corporate-events';
import { handleListCorporateEnquiries, handleUpdateCorporateEnquiry } from './admin/corporate-enquiries';
import { handleInstagramAdmin } from './admin/instagram';
import { handleQuizAdmin } from './admin/quizzes';
import { handleQuizSocket } from './quiz/live';
import { QuizRoom } from './quiz/room';
import { handleSummary } from './admin/summary';
import { handleDismissNeeds, handleRestoreNeeds } from './admin/needs-you';
import { handleSearch } from './admin/search';
import { handleLog } from './admin/log';
import {
  handleCreateFinanceAccount,
  handleCreateFinanceCategory,
  handleCreateFinanceTransaction,
  handleExportFinanceTransactions,
  handleFinanceBootstrap,
  handleFinanceSummary,
  handleGetFinanceTransaction,
  handleImportFinanceTransactions,
  handleListFinanceTransactions,
  handleUpdateFinanceAccount,
  handleUpdateFinanceTransaction,
  handleVoidFinanceTransaction,
} from './admin/finance';
import {
  handleListTournaments,
  handleCreateTournament,
  handleGetTournament,
  handleUpdateTournament,
  handleDeleteTournament,
  handleAddTournamentGame,
  handleUpdateTournamentGame,
  handleDeleteTournamentGame,
  handleSyncTournamentPlayers,
  handleAddTournamentPlayer,
  handleUpdateTournamentPlayer,
  handleDeleteTournamentPlayer,
  handleSetTournamentPlayerSeeds,
  handleGenerateTournamentSchedule,
  handleGenerateNextRound,
  handleDeleteLastRound,
  handleSwapTournamentPlayers,
  handleSaveTableScores,
  handleClearTableScores,
  handleLogOpenPlayTable,
  handleDeleteOpenPlayTable,
  handleExportTournament,
} from './admin/tournaments';
import { resolveRole } from './guest/auth';
import { handleGuestRequest } from './guest';
import { syncCfAccessGroup } from './guest/cf-access';
import { handleCalendarConnection, handleCalendarDisconnect, handleEventInvite, handleEventInviteSync } from './google-calendar/admin';
import { checkConnection } from './google-calendar/connection';
import { handleCalendarCallback, handleCalendarConnect } from './google-calendar/oauth';
import { mayChangeBookings, syncWaitingEvents } from './google-calendar/sync';
import { sendDueReminders } from './online-reminders';
import {
  handleAnalyticsAsk,
  handleAnalyticsBudget,
  handleAnalyticsHistory,
  handleAnalyticsListThreads,
  handleAnalyticsGetThread,
  handleAnalyticsDeleteThread,
} from './admin/analytics/handler';

export interface Env {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_KEY: string;
  UPI_ID: string;
  RESEND_API_KEY?: string;
  BGC_SITE_URL: string;
  CF_ACCESS_TEAM_DOMAIN: string;
  CF_ACCESS_AUD: string;
  ADMIN_EMAILS: string;
  ENVIRONMENT: string;
  PAGES_DEPLOY_HOOK?: string;
  REPLAY_TO_BGC_SECRET: string;
  REPLAY_WORKER_URL: string;
  CF_API_TOKEN?: string;
  CF_ACCOUNT_ID?: string;
  CF_ACCESS_GROUP_ID?: string;
  DRIVE_API_KEY: string;
  EVENT_PHOTOS_FOLDER_ID: string;
  DD_SUBMISSION_EMAILS?: string;
  DD_DEADLINE?: string;
  // Comma-separated recipients for new /corporate enquiry alerts; falls back to ADMIN_EMAILS.
  CORPORATE_ENQUIRY_EMAILS?: string;
  // "razorpay" enables online Razorpay checkout/links; unset or "manual_upi" falls back to legacy UPI.
  PAYMENT_MODE?: string;
  RAZORPAY_KEY_ID?: string;
  RAZORPAY_KEY_SECRET?: string;
  RAZORPAY_WEBHOOK_SECRET?: string;
  AI?: Ai;
  AI_ANALYTICS_DAILY_NEURON_LIMIT?: string;
  BGG_API_TOKEN?: string;
  // Instagram DM bot (worker/src/instagram). All optional: without them the bot stays disconnected.
  INSTAGRAM_APP_ID?: string;
  INSTAGRAM_ACCOUNT_ID?: string;
  INSTAGRAM_APP_SECRET?: string;
  // Only if Meta signs webhooks with a different secret from the sign-in one.
  INSTAGRAM_WEBHOOK_SECRET?: string;
  INSTAGRAM_VERIFY_TOKEN?: string;
  INSTAGRAM_TOKEN_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  // Google Calendar invites for online events (worker/src/google-calendar).
  // All optional: without them online events work, but nobody gets an invite.
  GOOGLE_CALENDAR_CLIENT_ID?: string;
  GOOGLE_CALENDAR_CLIENT_SECRET?: string;
  GOOGLE_CALENDAR_TOKEN_KEY?: string;
  // Live quizzes: one room per join code (worker/src/quiz/room.ts).
  QUIZ_ROOM: DurableObjectNamespace<QuizRoom>;
}

// The Workers runtime finds Durable Object classes among the entry file's exports.
export { QuizRoom };

export type AdminContext =
  | { email: string; role: 'admin' }
  | { email: string; role: 'guest'; eventIds: string[] }
  | { email: string; role: 'none' };

function syncInvitesInBackground(env: Env, ctx: ExecutionContext): void {
  if (!env.GOOGLE_CALENDAR_TOKEN_KEY) return;
  ctx.waitUntil(syncWaitingEvents(env).catch((err) => console.error('[google-calendar] sync failed', err)));
}

function corsHeaders(origin: string | null): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Cf-Access-Jwt-Assertion, Mcp-Session-Id, Mcp-Protocol-Version',
    'Access-Control-Allow-Credentials': 'true',
  };
}

async function gateAdmin(request: Request, env: Env): Promise<{ ok: true; admin: AdminContext } | { ok: false; response: Response }> {
  // Local dev escape hatch: when ENVIRONMENT=development, accept the
  // first email from ADMIN_EMAILS as a full admin without verifying a JWT.
  if (env.ENVIRONMENT === 'development') {
    const fallback = env.ADMIN_EMAILS.split(',')[0]?.trim();
    if (fallback) return { ok: true, admin: { email: fallback, role: 'admin' } };
  }

  const token = request.headers.get('Cf-Access-Jwt-Assertion') || '';
  const result = await verifyAccessJwt(token, env);
  if (!result.ok) {
    return {
      ok: false,
      response: new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    };
  }

  const admin = await resolveRole(result.email, env);
  if (admin.role === 'none') {
    return {
      ok: false,
      response: new Response(JSON.stringify({ error: 'Forbidden' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }),
    };
  }
  return { ok: true, admin };
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const headers = corsHeaders(origin);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }

    try {
      if (url.pathname === '/api/quiz/live') return await handleQuizSocket(url, request, env);

      let response: Response;

      if (url.pathname === '/api/lookup-phone' && request.method === 'POST') {
        response = await handleLookupPhone(request, env);
      } else if (url.pathname === '/api/replay-pass-check' && request.method === 'POST') {
        response = await handleReplayPassCheck(request, env);
      } else if (url.pathname === '/api/register' && request.method === 'POST') {
        response = await handleRegister(request, env, ctx);
      } else if (url.pathname.startsWith('/api/event-spots/') && request.method === 'GET') {
        const eventId = url.pathname.split('/api/event-spots/')[1];
        response = await handleEventSpots(eventId, env);
      } else if (url.pathname === '/api/guild-plans' && request.method === 'GET') {
        response = await handleGuildPlans(env);
      } else if (url.pathname === '/api/guild-purchase' && request.method === 'POST') {
        response = await handleGuildPurchase(request, env, ctx);
      } else if (url.pathname === '/api/lead' && request.method === 'POST') {
        response = await handleLead(request, env);
      } else if (url.pathname === '/api/dd-submit' && request.method === 'POST') {
        response = await handleDdSubmit(request, env, ctx);
      } else if (url.pathname === '/api/corporate-enquiry' && request.method === 'POST') {
        response = await handleCorporateEnquiry(request, env, ctx);
      } else if (url.pathname === '/api/waitlist' && request.method === 'POST') {
        response = await handleWaitlist(request, env, ctx);
      } else if (url.pathname === '/api/guild-status' && request.method === 'POST') {
        response = await handleGuildStatus(request, env);
      } else if (url.pathname === '/api/event-photos' && request.method === 'GET') {
        response = await handleEventPhotos(request, env, ctx);
      } else if (url.pathname.startsWith('/api/event-photos/folder/') && request.method === 'GET') {
        const folderId = decodeURIComponent(url.pathname.split('/api/event-photos/folder/')[1] ?? '');
        response = await handleEventPhotosFolder(folderId, request, env, ctx);
      } else if (url.pathname.startsWith('/api/event-photos/image/') && request.method === 'GET') {
        const fileId = decodeURIComponent(url.pathname.split('/api/event-photos/image/')[1] ?? '');
        response = await handleEventPhotoImage(fileId, request, env, ctx);
      } else if (url.pathname.startsWith('/api/event-photos/google/') && request.method === 'GET') {
        const eventId = decodeURIComponent(url.pathname.split('/api/event-photos/google/')[1] ?? '');
        response = await handleGooglePhotosAlbum(eventId, request, env, ctx);
      } else if (url.pathname.startsWith('/api/event-photos/google-image/') && request.method === 'GET') {
        const token = decodeURIComponent(url.pathname.split('/api/event-photos/google-image/')[1] ?? '');
        response = await handleGooglePhotoImage(token, request, env, ctx);
      } else if (url.pathname.startsWith('/api/event-photos/cover/folder/') && request.method === 'GET') {
        const folderId = decodeURIComponent(url.pathname.split('/api/event-photos/cover/folder/')[1] ?? '');
        response = await handleDriveCover(folderId, request, env, ctx);
      } else if (url.pathname.startsWith('/api/event-photos/cover/google/') && request.method === 'GET') {
        const eventId = decodeURIComponent(url.pathname.split('/api/event-photos/cover/google/')[1] ?? '');
        response = await handleGooglePhotosCover(eventId, request, env, ctx);
      } else if (url.pathname === '/api/leaderboard' && request.method === 'GET') {
        response = await handleGetLeaderboard(url, env);
      } else if (url.pathname === '/api/leaderboard/quizzes' && request.method === 'GET') {
        response = await handleQuizLeaderboard(env);
      } else if (/^\/api\/leaderboard\/[^/]+$/.test(url.pathname) && request.method === 'GET') {
        const rawId = url.pathname.slice('/api/leaderboard/'.length);
        let tournamentId = '';
        try {
          tournamentId = decodeURIComponent(rawId);
        } catch {
          tournamentId = '';
        }
        response = await handleGetTournamentLeaderboard(tournamentId, env);
      } else if (url.pathname === '/api/payments/config' && request.method === 'GET') {
        response = handleGetPaymentConfig(env);
      } else if (url.pathname === '/api/payments/verify' && request.method === 'POST') {
        response = await handleVerifyPayment(request, env, ctx);
      } else if (url.pathname === '/api/payments/callback' && (request.method === 'POST' || request.method === 'GET')) {
        response = await handlePaymentCallback(request, env, ctx);
      } else if (url.pathname === '/api/payments/cancel-hold' && request.method === 'POST') {
        response = await handleCancelPaymentHold(request, env);
      } else if (/^\/api\/payments\/order\/[^/]+$/.test(url.pathname) && request.method === 'GET') {
        const orderId = decodeURIComponent(url.pathname.slice('/api/payments/order/'.length));
        response = await handleGetPaymentOrder(orderId, url, env, ctx);
      } else if (url.pathname === '/api/webhooks/razorpay' && request.method === 'POST') {
        response = await handleRazorpayWebhook(request, env, ctx);
      } else if (url.pathname === '/api/webhooks/instagram' && request.method === 'GET') {
        response = await handleInstagramVerify(url, env);
      } else if (url.pathname === '/api/webhooks/instagram' && request.method === 'POST') {
        response = await handleInstagramWebhook(request, env, ctx);
      } else if (url.pathname === '/api/instagram/oauth/callback' && request.method === 'GET') {
        response = await handleInstagramCallback(request, env);
      } else if (url.pathname === '/api/google/oauth/callback' && request.method === 'GET') {
        response = await handleCalendarCallback(request, env, () => syncInvitesInBackground(env, ctx));
      } else if (url.pathname === '/mcp') {
        response = await handleMcp(request, env, ctx, ALL_TOOLS);
      } else if (url.pathname.startsWith('/api/admin/')) {
        const gate = await gateAdmin(request, env);
        if (!gate.ok) {
          response = gate.response;
        } else if (gate.admin.role === 'guest') {
          response = await handleGuestRequest(url, request, env, ctx, gate.admin);
        } else {
          let adminResponse: Response | null = null;
          if (url.pathname === '/api/admin/cancel-registration' && request.method === 'POST') {
            adminResponse = await handleCancelRegistration(request, env, ctx, gate.admin.email, true);
          } else if (url.pathname === '/api/admin/cancel-guild-membership' && request.method === 'POST') {
            adminResponse = await handleCancelGuildMembership(request, env, ctx, gate.admin.email, true);
          }

          if (!adminResponse) {
            const eventsMatch = url.pathname.match(/^\/api\/admin\/events(?:\/([^/]+))?$/);
            if (eventsMatch) {
              const eventId = eventsMatch[1];
              if (!eventId && request.method === 'GET') adminResponse = await handleListEvents(env);
              else if (!eventId && request.method === 'POST') adminResponse = await handleCreateEvent(request, env, ctx, gate.admin.email);
              else if (eventId && request.method === 'GET') adminResponse = await handleGetEvent(eventId, env);
              else if (eventId && request.method === 'PATCH') adminResponse = await handleUpdateEvent(eventId, request, env, ctx, gate.admin.email);
              else if (eventId && request.method === 'DELETE') adminResponse = await handleDeleteEvent(eventId, env, ctx);
              else adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
            }
          }

          if (!adminResponse) {
            const inviteMatch = url.pathname.match(/^\/api\/admin\/events\/([^/]+)\/invite(\/sync)?$/);
            if (inviteMatch && !inviteMatch[2] && request.method === 'GET') adminResponse = await handleEventInvite(inviteMatch[1], env);
            else if (inviteMatch?.[2] && request.method === 'POST') adminResponse = await handleEventInviteSync(inviteMatch[1], env);
          }

          if (!adminResponse && url.pathname === '/api/admin/google-calendar' && request.method === 'GET') {
            adminResponse = await handleCalendarConnection(env);
          }

          if (!adminResponse && url.pathname === '/api/admin/google-calendar/connect' && request.method === 'POST') {
            adminResponse = await handleCalendarConnect(env, gate.admin.email);
          }

          if (!adminResponse && url.pathname === '/api/admin/google-calendar/disconnect' && request.method === 'POST') {
            adminResponse = await handleCalendarDisconnect(env);
          }

          if (!adminResponse && url.pathname === '/api/admin/games/export' && request.method === 'GET') {
            adminResponse = await handleExportGames(request, env);
          }

          if (!adminResponse && url.pathname === '/api/admin/games/owners-summary' && request.method === 'GET') {
            adminResponse = await handleOwnersSummary(env);
          }

          if (!adminResponse && url.pathname === '/api/admin/games/bgg-search' && request.method === 'GET') {
            adminResponse = await handleBggSearch(request, env);
          }

          if (!adminResponse && url.pathname === '/api/admin/games/bgg-lookup' && request.method === 'POST') {
            adminResponse = await handleBggLookup(request, env);
          }

          if (!adminResponse) {
            const gamesMatch = url.pathname.match(/^\/api\/admin\/games(?:\/([^/]+))?$/);
            if (gamesMatch) {
              const gameId = gamesMatch[1];
              if (!gameId && request.method === 'GET') adminResponse = await handleListGames(env);
              else if (!gameId && request.method === 'POST') adminResponse = await handleCreateGame(request, env);
              else if (gameId && request.method === 'GET') adminResponse = await handleGetGame(gameId, env);
              else if (gameId && request.method === 'PATCH') adminResponse = await handleUpdateGame(gameId, request, env);
              else adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
            }
          }

          if (!adminResponse && url.pathname === '/api/admin/whoami' && request.method === 'GET') {
            adminResponse = new Response(JSON.stringify({ email: gate.admin.email, role: 'admin' }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }

          if (!adminResponse && url.pathname === '/api/admin/lookup-phone' && request.method === 'POST') {
            adminResponse = await handleAdminLookupPhone(request, env);
          }

          if (!adminResponse && url.pathname === '/api/admin/summary' && request.method === 'GET') {
            adminResponse = await handleSummary(env);
          }

          if (!adminResponse && url.pathname === '/api/admin/needs-you/dismiss' && request.method === 'POST') {
            adminResponse = await handleDismissNeeds(request, env, gate.admin.email);
          }

          if (!adminResponse && url.pathname === '/api/admin/needs-you/restore' && request.method === 'POST') {
            adminResponse = await handleRestoreNeeds(request, env);
          }

          if (!adminResponse && url.pathname === '/api/admin/search' && request.method === 'GET') {
            adminResponse = await handleSearch(request, env);
          }

          if (!adminResponse && url.pathname === '/api/admin/log' && request.method === 'POST') {
            adminResponse = await handleLog(request, env, gate.admin.email);
          }

          if (!adminResponse && url.pathname === '/api/admin/finance/bootstrap' && request.method === 'GET') {
            adminResponse = await handleFinanceBootstrap(env);
          }

          if (!adminResponse && url.pathname === '/api/admin/finance/summary' && request.method === 'GET') {
            adminResponse = await handleFinanceSummary(url, env);
          }

          if (!adminResponse && url.pathname === '/api/admin/finance/export' && request.method === 'GET') {
            adminResponse = await handleExportFinanceTransactions(request, env);
          }

          if (!adminResponse && url.pathname === '/api/admin/finance/import' && request.method === 'POST') {
            adminResponse = await handleImportFinanceTransactions(request, env, gate.admin.email);
          }

          if (!adminResponse && url.pathname === '/api/admin/finance/accounts' && request.method === 'POST') {
            adminResponse = await handleCreateFinanceAccount(request, env);
          }

          if (!adminResponse) {
            const financeAccountMatch = url.pathname.match(/^\/api\/admin\/finance\/accounts\/([^/]+)$/);
            if (financeAccountMatch && request.method === 'PATCH') {
              adminResponse = await handleUpdateFinanceAccount(financeAccountMatch[1], request, env);
            }
          }

          if (!adminResponse && url.pathname === '/api/admin/finance/categories' && request.method === 'POST') {
            adminResponse = await handleCreateFinanceCategory(request, env);
          }

          if (!adminResponse && url.pathname === '/api/admin/finance/transactions' && request.method === 'GET') {
            adminResponse = await handleListFinanceTransactions(url, env);
          }

          if (!adminResponse && url.pathname === '/api/admin/finance/transactions' && request.method === 'POST') {
            adminResponse = await handleCreateFinanceTransaction(request, env, gate.admin.email);
          }

          if (!adminResponse) {
            const financeVoidMatch = url.pathname.match(/^\/api\/admin\/finance\/transactions\/([^/]+)\/void$/);
            if (financeVoidMatch && request.method === 'POST') {
              adminResponse = await handleVoidFinanceTransaction(financeVoidMatch[1], request, env, gate.admin.email);
            }
          }

          if (!adminResponse) {
            const financeTransactionMatch = url.pathname.match(/^\/api\/admin\/finance\/transactions\/([^/]+)$/);
            if (financeTransactionMatch) {
              const transactionId = financeTransactionMatch[1];
              if (request.method === 'GET') adminResponse = await handleGetFinanceTransaction(transactionId, env);
              else if (request.method === 'PATCH') {
                adminResponse = await handleUpdateFinanceTransaction(transactionId, request, env, gate.admin.email);
              } else {
                adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
              }
            }
          }

          if (!adminResponse && url.pathname === '/api/admin/finance/razorpay/overview' && request.method === 'GET') {
            adminResponse = await handleAdminRazorpayOverview(env);
          }

          if (!adminResponse && url.pathname === '/api/admin/finance/razorpay/sync-settlements' && request.method === 'POST') {
            adminResponse = await handleAdminSyncSettlements(env);
          }

          if (!adminResponse && url.pathname === '/api/admin/finance/payment-links') {
            if (request.method === 'GET') adminResponse = await handleListManualPaymentLinks(url, env);
            else if (request.method === 'POST') adminResponse = await handleCreateManualPaymentLink(request, env, gate.admin.email);
            else adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
          }

          if (!adminResponse) {
            const cancelManualLinkMatch = url.pathname.match(/^\/api\/admin\/finance\/payment-links\/([^/]+)\/cancel$/);
            if (cancelManualLinkMatch && request.method === 'POST') {
              adminResponse = await handleCancelManualPaymentLink(decodeURIComponent(cancelManualLinkMatch[1]), env);
            }
          }

          if (!adminResponse) {
            const reconcileManualLinkMatch = url.pathname.match(/^\/api\/admin\/finance\/payment-links\/([^/]+)\/reconcile$/);
            if (reconcileManualLinkMatch && request.method === 'POST') {
              adminResponse = await handleReconcileManualPaymentLink(decodeURIComponent(reconcileManualLinkMatch[1]), env, ctx);
            }
          }

          if (!adminResponse && url.pathname === '/api/admin/payments' && request.method === 'GET') {
            adminResponse = await handleAdminListPayments(url, env);
          }

          if (!adminResponse) {
            const refundMatch = url.pathname.match(/^\/api\/admin\/payments\/([^/]+)\/refund$/);
            if (refundMatch && request.method === 'POST') {
              adminResponse = await handleAdminRefundPayment(decodeURIComponent(refundMatch[1]), request, env, ctx, gate.admin.email);
            }
          }

          if (!adminResponse) {
            const forceConfirmMatch = url.pathname.match(/^\/api\/admin\/payments\/([^/]+)\/force-confirm$/);
            if (forceConfirmMatch && request.method === 'POST') {
              adminResponse = await handleAdminForceConfirmPayment(decodeURIComponent(forceConfirmMatch[1]), env, ctx, gate.admin.email);
            }
          }

          if (!adminResponse) {
            const reconcileOrderMatch = url.pathname.match(/^\/api\/admin\/payments\/orders\/([^/]+)\/reconcile$/);
            if (reconcileOrderMatch && request.method === 'POST') {
              adminResponse = await handleAdminReconcileOrder(decodeURIComponent(reconcileOrderMatch[1]), env, ctx);
            }
          }

          if (!adminResponse) {
            const getPaymentMatch = url.pathname.match(/^\/api\/admin\/payments\/([^/]+)$/);
            if (getPaymentMatch && request.method === 'GET') {
              adminResponse = await handleAdminGetPayment(decodeURIComponent(getPaymentMatch[1]), env);
            }
          }

          if (!adminResponse) {
            const regLinkMatch = url.pathname.match(/^\/api\/admin\/registrations\/([^/]+)\/payment-link$/);
            if (regLinkMatch && request.method === 'POST') {
              adminResponse = await handleAdminCreatePaymentLink('registration', regLinkMatch[1], request, env, ctx, gate.admin.email);
            }
          }

          if (!adminResponse) {
            const partialPreviewMatch = url.pathname.match(/^\/api\/admin\/registrations\/([^/]+)\/partial-cancel-preview$/);
            if (partialPreviewMatch && request.method === 'POST') {
              adminResponse = await handlePartialCancelPreview(partialPreviewMatch[1], request, env);
            }
          }

          if (!adminResponse) {
            const cancelSeatsMatch = url.pathname.match(/^\/api\/admin\/registrations\/([^/]+)\/cancel-seats$/);
            if (cancelSeatsMatch && request.method === 'POST') {
              adminResponse = await handlePartialCancelSeats(cancelSeatsMatch[1], request, env, ctx, gate.admin.email);
            }
          }

          if (!adminResponse) {
            const gmLinkMatch = url.pathname.match(/^\/api\/admin\/guild-members\/([^/]+)\/payment-link$/);
            if (gmLinkMatch && request.method === 'POST') {
              adminResponse = await handleAdminCreatePaymentLink('guild', gmLinkMatch[1], request, env, ctx, gate.admin.email);
            }
          }

          if (!adminResponse && url.pathname === '/api/admin/registrations/manual' && request.method === 'POST') {
            adminResponse = await handleManualRegister(request, env, ctx, gate.admin.email);
          }

          if (!adminResponse && url.pathname === '/api/admin/registrations/export' && request.method === 'GET') {
            adminResponse = await handleExportRegistrations(request, env);
          }

          if (!adminResponse) {
            const regsMatch = url.pathname.match(/^\/api\/admin\/registrations(?:\/([^/]+))?$/);
            if (regsMatch) {
              const regId = regsMatch[1];
              if (!regId && request.method === 'GET') adminResponse = await handleListRegistrations(url, env);
              else if (regId && regId !== 'manual' && request.method === 'GET') adminResponse = await handleGetRegistration(regId, env);
              else if (regId && regId !== 'manual' && request.method === 'PATCH') adminResponse = await handleUpdateRegistration(regId, request, env, gate.admin.email, false, ctx);
              else if (regId !== 'manual') adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
            }
          }

          if (!adminResponse) {
            const planOnSaleMatch = url.pathname.match(/^\/api\/admin\/guild-plans\/([^/]+)\/on-sale$/);
            const planMatch = url.pathname.match(/^\/api\/admin\/guild-plans(?:\/([^/]+))?$/);
            if (planOnSaleMatch && request.method === 'POST') {
              adminResponse = await handleSetGuildPlanOnSale(planOnSaleMatch[1], request, env, gate.admin.email);
            } else if (planMatch) {
              const planId = planMatch[1];
              if (!planId && request.method === 'GET') adminResponse = await handleListGuildPlans(env);
              else if (planId && request.method === 'PATCH') adminResponse = await handleUpdateGuildPlan(planId, request, env, gate.admin.email);
              else if (planId && request.method === 'DELETE') adminResponse = await handleDeleteGuildPlan(planId, env);
              else adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
            }
          }

          if (!adminResponse) {
            const guildPromoMatch = url.pathname.match(/^\/api\/admin\/guild-promos(?:\/([^/]+))?$/);
            if (guildPromoMatch) {
              const promoId = guildPromoMatch[1];
              if (!promoId && request.method === 'GET') adminResponse = await handleListGuildPromos(env);
              else if (!promoId && request.method === 'POST') adminResponse = await handleCreateGuildPromo(request, env, gate.admin.email);
              else if (promoId && request.method === 'PATCH') adminResponse = await handleUpdateGuildPromo(promoId, request, env, gate.admin.email);
              else if (promoId && request.method === 'DELETE') adminResponse = await handleDeleteGuildPromo(promoId, env);
              else adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
            }
          }

          if (!adminResponse && url.pathname === '/api/admin/guild-members/export' && request.method === 'GET') {
            adminResponse = await handleExportGuildMembers(request, env);
          }

          if (!adminResponse) {
            const gmMatch = url.pathname.match(/^\/api\/admin\/guild-members(?:\/([^/]+))?$/);
            if (gmMatch) {
              const gmId = gmMatch[1];
              if (!gmId && request.method === 'GET') adminResponse = await handleListGuildMembers(url, env);
              else if (!gmId && request.method === 'POST') adminResponse = await handleCreateGuildMember(request, env, ctx, gate.admin.email);
              else if (gmId && request.method === 'GET') adminResponse = await handleGetGuildMember(gmId, env);
              else if (gmId && request.method === 'PATCH') adminResponse = await handleUpdateGuildMember(gmId, request, env, gate.admin.email, ctx);
              else adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
            }
          }

          if (!adminResponse && url.pathname === '/api/admin/leads/export' && request.method === 'GET') {
            adminResponse = await handleExportLeads(request, env);
          }

          if (!adminResponse) {
            const leadsMatch = url.pathname.match(/^\/api\/admin\/leads(?:\/([^/]+))?$/);
            if (leadsMatch) {
              const leadId = leadsMatch[1];
              if (!leadId && request.method === 'GET') adminResponse = await handleListLeads(request, env);
              else if (leadId && leadId !== 'export' && request.method === 'PATCH') adminResponse = await handleUpdateLead(leadId, request, env);
              else adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
            }
          }

          if (!adminResponse) {
            const promosMatch = url.pathname.match(/^\/api\/admin\/promos(?:\/([^/]+))?$/);
            if (promosMatch) {
              const promoId = promosMatch[1];
              if (!promoId && request.method === 'GET') adminResponse = await handleListPromos(url, env);
              else if (!promoId && request.method === 'POST') adminResponse = await handleCreatePromo(request, env, gate.admin.email);
              else if (promoId && request.method === 'PATCH') adminResponse = await handleUpdatePromo(promoId, request, env);
              else if (promoId && request.method === 'DELETE') adminResponse = await handleDeletePromo(promoId, env);
              else adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
            }
          }

          if (!adminResponse && url.pathname === '/api/admin/corporate-events/logo' && request.method === 'POST') {
            adminResponse = await handleUploadCorporateLogo(request, env);
          }

          if (!adminResponse) {
            const corpMatch = url.pathname.match(/^\/api\/admin\/corporate-events(?:\/([^/]+))?$/);
            if (corpMatch) {
              const corpId = corpMatch[1];
              if (!corpId && request.method === 'GET') adminResponse = await handleListCorporateEvents(env);
              else if (!corpId && request.method === 'POST') adminResponse = await handleCreateCorporateEvent(request, env);
              else if (corpId && request.method === 'PATCH') adminResponse = await handleUpdateCorporateEvent(corpId, request, env);
              else if (corpId && request.method === 'DELETE') adminResponse = await handleDeleteCorporateEvent(corpId, env);
              else adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
            }
          }

          if (!adminResponse) {
            const enquiryMatch = url.pathname.match(/^\/api\/admin\/corporate-enquiries(?:\/([^/]+))?$/);
            if (enquiryMatch) {
              const enquiryId = enquiryMatch[1];
              if (!enquiryId && request.method === 'GET') adminResponse = await handleListCorporateEnquiries(url, env);
              else if (enquiryId && request.method === 'PATCH') adminResponse = await handleUpdateCorporateEnquiry(enquiryId, request, env);
              else adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
            }
          }

          if (!adminResponse) {
            adminResponse = await handleInstagramAdmin(url, request, env, gate.admin.email);
          }

          if (!adminResponse) {
            adminResponse = await handleQuizAdmin(url, request, env, gate.admin.email);
          }

          if (!adminResponse && url.pathname === '/api/admin/community-hosts') {
            if (request.method === 'GET') adminResponse = await handleListCommunityHosts(env);
            else if (request.method === 'POST') adminResponse = await handleCreateCommunityHost(request, env);
            else adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
          }

          if (!adminResponse && url.pathname === '/api/admin/users') {
            if (request.method === 'GET') adminResponse = await handleListUsers(url, env);
            else if (request.method === 'POST') adminResponse = await handleCreateUser(request, env);
            else adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
          }

          if (!adminResponse) {
            const hostMatch = url.pathname.match(/^\/api\/admin\/users\/([^/]+)\/community-host$/);
            if (hostMatch && request.method === 'POST') {
              adminResponse = await handleSetCommunityHost(hostMatch[1], request, env);
            }
          }

          if (!adminResponse) {
            const userCreditsMatch = url.pathname.match(/^\/api\/admin\/users\/([^/]+)\/credits$/);
            if (userCreditsMatch && request.method === 'POST') {
              adminResponse = await handleAdjustUserCredits(userCreditsMatch[1], request, env, gate.admin.email);
            }
          }

          if (!adminResponse) {
            const userMatch = url.pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
            if (userMatch) {
              const userId = userMatch[1];
              if (request.method === 'GET') adminResponse = await handleGetUser(userId, env);
              else if (request.method === 'PATCH') adminResponse = await handleUpdateUser(userId, request, env);
              else adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
            }
          }

          if (!adminResponse) {
            const tournamentGameMatch = url.pathname.match(/^\/api\/admin\/tournaments\/([^/]+)\/games\/([^/]+)$/);
            if (tournamentGameMatch) {
              const [, tournamentId, tgId] = tournamentGameMatch;
              if (request.method === 'PATCH') {
                adminResponse = await handleUpdateTournamentGame(tournamentId, tgId, request, env);
              } else if (request.method === 'DELETE') {
                adminResponse = await handleDeleteTournamentGame(tournamentId, tgId, env);
              } else {
                adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), {
                  status: 405,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
            }
          }

          if (!adminResponse) {
            const tournamentGamesMatch = url.pathname.match(/^\/api\/admin\/tournaments\/([^/]+)\/games$/);
            if (tournamentGamesMatch) {
              const tournamentId = tournamentGamesMatch[1];
              if (request.method === 'POST') {
                adminResponse = await handleAddTournamentGame(tournamentId, request, env);
              } else {
                adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), {
                  status: 405,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
            }
          }

          if (!adminResponse) {
            const tournamentPlayersSyncMatch = url.pathname.match(/^\/api\/admin\/tournaments\/([^/]+)\/players\/sync$/);
            if (tournamentPlayersSyncMatch) {
              const tournamentId = tournamentPlayersSyncMatch[1];
              if (request.method === 'POST') {
                adminResponse = await handleSyncTournamentPlayers(tournamentId, request, env);
              } else {
                adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), {
                  status: 405,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
            }
          }

          if (!adminResponse) {
            const tournamentPlayerSeedsMatch = url.pathname.match(/^\/api\/admin\/tournaments\/([^/]+)\/players\/seeds$/);
            if (tournamentPlayerSeedsMatch) {
              const tournamentId = tournamentPlayerSeedsMatch[1];
              if (request.method === 'POST') {
                adminResponse = await handleSetTournamentPlayerSeeds(tournamentId, request, env, gate.admin.email);
              } else {
                adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), {
                  status: 405,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
            }
          }

          if (!adminResponse) {
            const tournamentPlayerMatch = url.pathname.match(/^\/api\/admin\/tournaments\/([^/]+)\/players\/([^/]+)$/);
            if (tournamentPlayerMatch) {
              const [, tournamentId, tpId] = tournamentPlayerMatch;
              if (request.method === 'PATCH') {
                adminResponse = await handleUpdateTournamentPlayer(tournamentId, tpId, request, env);
              } else if (request.method === 'DELETE') {
                adminResponse = await handleDeleteTournamentPlayer(tournamentId, tpId, env);
              } else {
                adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), {
                  status: 405,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
            }
          }

          if (!adminResponse) {
            const tournamentPlayersMatch = url.pathname.match(/^\/api\/admin\/tournaments\/([^/]+)\/players$/);
            if (tournamentPlayersMatch) {
              const tournamentId = tournamentPlayersMatch[1];
              if (request.method === 'POST') {
                adminResponse = await handleAddTournamentPlayer(tournamentId, request, env);
              } else {
                adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), {
                  status: 405,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
            }
          }

          if (!adminResponse) {
            const tournamentGenerateMatch = url.pathname.match(/^\/api\/admin\/tournaments\/([^/]+)\/generate$/);
            if (tournamentGenerateMatch) {
              const tournamentId = tournamentGenerateMatch[1];
              if (request.method === 'POST') {
                adminResponse = await handleGenerateTournamentSchedule(tournamentId, request, env, gate.admin.email);
              } else {
                adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), {
                  status: 405,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
            }
          }

          if (!adminResponse) {
            const tournamentNextRoundMatch = url.pathname.match(/^\/api\/admin\/tournaments\/([^/]+)\/rounds\/next$/);
            if (tournamentNextRoundMatch) {
              const tournamentId = tournamentNextRoundMatch[1];
              if (request.method === 'POST') {
                adminResponse = await handleGenerateNextRound(tournamentId, request, env, gate.admin.email);
              } else {
                adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), {
                  status: 405,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
            }
          }

          if (!adminResponse) {
            const tournamentSwapMatch = url.pathname.match(/^\/api\/admin\/tournaments\/([^/]+)\/rounds\/([^/]+)\/swap$/);
            if (tournamentSwapMatch) {
              const [, tournamentId, roundId] = tournamentSwapMatch;
              if (request.method === 'POST') {
                adminResponse = await handleSwapTournamentPlayers(tournamentId, roundId, request, env, gate.admin.email);
              } else {
                adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), {
                  status: 405,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
            }
          }

          if (!adminResponse) {
            const tournamentRoundMatch = url.pathname.match(/^\/api\/admin\/tournaments\/([^/]+)\/rounds\/([^/]+)$/);
            if (tournamentRoundMatch) {
              const [, tournamentId, roundId] = tournamentRoundMatch;
              if (request.method === 'DELETE') {
                adminResponse = await handleDeleteLastRound(tournamentId, roundId, url, env, gate.admin.email);
              } else {
                adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), {
                  status: 405,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
            }
          }

          if (!adminResponse) {
            const tournamentScoresMatch = url.pathname.match(/^\/api\/admin\/tournaments\/([^/]+)\/tables\/([^/]+)\/scores$/);
            if (tournamentScoresMatch) {
              const [, tournamentId, tableId] = tournamentScoresMatch;
              if (request.method === 'PATCH') {
                adminResponse = await handleSaveTableScores(tournamentId, tableId, request, env, gate.admin.email);
              } else if (request.method === 'DELETE') {
                adminResponse = await handleClearTableScores(tournamentId, tableId, env, gate.admin.email);
              } else {
                adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), {
                  status: 405,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
            }
          }

          if (!adminResponse) {
            const openPlayTableMatch = url.pathname.match(/^\/api\/admin\/tournaments\/([^/]+)\/open-play\/tables\/([^/]+)$/);
            if (openPlayTableMatch) {
              const [, tournamentId, tableId] = openPlayTableMatch;
              if (request.method === 'DELETE') {
                adminResponse = await handleDeleteOpenPlayTable(tournamentId, tableId, env, gate.admin.email);
              } else {
                adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), {
                  status: 405,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
            }
          }

          if (!adminResponse) {
            const openPlayTablesMatch = url.pathname.match(/^\/api\/admin\/tournaments\/([^/]+)\/open-play\/tables$/);
            if (openPlayTablesMatch) {
              const tournamentId = openPlayTablesMatch[1];
              if (request.method === 'POST') {
                adminResponse = await handleLogOpenPlayTable(tournamentId, request, env, gate.admin.email);
              } else {
                adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), {
                  status: 405,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
            }
          }

          if (!adminResponse) {
            const tournamentExportMatch = url.pathname.match(/^\/api\/admin\/tournaments\/([^/]+)\/export$/);
            if (tournamentExportMatch) {
              const tournamentId = tournamentExportMatch[1];
              if (request.method === 'GET') {
                adminResponse = await handleExportTournament(tournamentId, env);
              } else {
                adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), {
                  status: 405,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
            }
          }

          if (!adminResponse) {
            const tournamentsMatch = url.pathname.match(/^\/api\/admin\/tournaments(?:\/([^/]+))?$/);
            if (tournamentsMatch) {
              const tournamentId = tournamentsMatch[1];
              if (!tournamentId && request.method === 'GET') {
                adminResponse = await handleListTournaments(url, env);
              } else if (!tournamentId && request.method === 'POST') {
                adminResponse = await handleCreateTournament(request, env, gate.admin.email);
              } else if (tournamentId && request.method === 'GET') {
                adminResponse = await handleGetTournament(tournamentId, env);
              } else if (tournamentId && request.method === 'PATCH') {
                adminResponse = await handleUpdateTournament(tournamentId, request, env, gate.admin.email);
              } else if (tournamentId && request.method === 'DELETE') {
                adminResponse = await handleDeleteTournament(tournamentId, url, env);
              } else {
                adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), {
                  status: 405,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
            }
          }

          if (!adminResponse) {
            if (url.pathname === '/api/admin/analytics/budget') {
              adminResponse = request.method === 'GET'
                ? await handleAnalyticsBudget(env)
                : new Response(JSON.stringify({ error: 'Method not allowed' }), {
                    status: 405,
                    headers: { 'Content-Type': 'application/json' },
                  });
            } else if (url.pathname === '/api/admin/analytics/ask') {
              adminResponse = request.method === 'POST'
                ? await handleAnalyticsAsk(request, env, ctx, gate.admin.email)
                : new Response(JSON.stringify({ error: 'Method not allowed' }), {
                    status: 405,
                    headers: { 'Content-Type': 'application/json' },
                  });
            } else if (url.pathname === '/api/admin/analytics/history') {
              adminResponse = request.method === 'GET'
                ? await handleAnalyticsHistory(url, env)
                : new Response(JSON.stringify({ error: 'Method not allowed' }), {
                    status: 405,
                    headers: { 'Content-Type': 'application/json' },
                  });
            } else if (url.pathname === '/api/admin/analytics/threads') {
              adminResponse = request.method === 'GET'
                ? await handleAnalyticsListThreads(url, env)
                : new Response(JSON.stringify({ error: 'Method not allowed' }), {
                    status: 405,
                    headers: { 'Content-Type': 'application/json' },
                  });
            } else {
              const threadMatch = url.pathname.match(/^\/api\/admin\/analytics\/threads\/([^/]+)$/);
              if (threadMatch) {
                const threadId = decodeURIComponent(threadMatch[1]);
                if (request.method === 'GET') {
                  adminResponse = await handleAnalyticsGetThread(threadId, env);
                } else if (request.method === 'DELETE') {
                  adminResponse = await handleAnalyticsDeleteThread(threadId, env);
                } else {
                  adminResponse = new Response(JSON.stringify({ error: 'Method not allowed' }), {
                    status: 405,
                    headers: { 'Content-Type': 'application/json' },
                  });
                }
              }
            }
          }

          response = adminResponse ?? new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
        }
      } else {
        response = new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
      }

      if (mayChangeBookings(request.method, url.pathname)) syncInvitesInBackground(env, ctx);

      const newHeaders = new Headers(response.headers);
      for (const [key, value] of Object.entries(headers)) {
        newHeaders.set(key, value);
      }
      return new Response(response.body, { status: response.status, headers: newHeaders });
    } catch (err) {
      console.error('[worker] error', err);
      return new Response(
        JSON.stringify({ error: 'Internal server error' }),
        { status: 500, headers: { ...headers, 'Content-Type': 'application/json' } }
      );
    }
  },

  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    if (event.cron === '*/10 * * * *') {
      ctx.waitUntil(
        (async () => {
          const supabase = getSupabase(env);
          const released = await releaseExpiredPaymentHolds(supabase);
          const reconciled = await reconcileStaleOrders(env, ctx);
          if (released > 0 || reconciled > 0) {
            console.log(`[worker] cron hold sweep: released=${released}, reconciled=${reconciled}`);
          }
        })().catch((err) => console.error('[worker] payment hold sweep failed:', err)),
      );
      syncInvitesInBackground(env, ctx);
      ctx.waitUntil(sendDueReminders(env).catch((err) => console.error('[online-reminders] failed', err)));
      if (env.INSTAGRAM_TOKEN_KEY) {
        ctx.waitUntil(sweepInstagram(env).catch((err) => console.error('[instagram] sweep failed', err)));
      }
      return;
    }

    ctx.waitUntil(syncCfAccessGroup(env));
    if (env.INSTAGRAM_TOKEN_KEY) ctx.waitUntil(runInstagramDailyJobs(env));
    if (env.GOOGLE_CALENDAR_TOKEN_KEY) {
      ctx.waitUntil(checkConnection(getSupabase(env), env).catch((err) => console.error('[google-calendar] daily check failed', err)));
    }
    ctx.waitUntil(
      syncRecentSettlements(env, 15)
        .then((res) => {
          if (res.synced > 0) console.log(`[worker] daily settlement sync: synced=${res.synced}, reconciled=${res.reconciled}`);
        })
        .catch((err) => console.error('[worker] daily settlement sync failed:', err)),
    );
    if (!env.PAGES_DEPLOY_HOOK) {
      console.warn('[worker] scheduled rebuild skipped: PAGES_DEPLOY_HOOK not set');
      return;
    }
    ctx.waitUntil(
      fetch(env.PAGES_DEPLOY_HOOK, { method: 'POST' })
        .then((r) => console.log('[worker] pages rebuild triggered:', r.status))
        .catch((err) => console.error('[worker] pages rebuild failed:', err))
    );
  },
};
