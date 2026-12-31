import { lazy, Suspense } from 'react';
import { Routes, Route, Navigate, useLocation, useParams } from 'react-router-dom';
import Layout from './components/Layout';
import Dashboard from './pages/Dashboard';
const AskAI = lazy(() => import('./pages/AskAI'));
// Events room
import EventsList from './pages/EventsList';
import PastEventsList from './pages/PastEventsList';
import EventDetail from './pages/EventDetail';
import EventGuestsPage from './pages/EventGuestsPage';
import EventDrawer from './pages/EventDrawer';
import RegistrationsList from './pages/RegistrationsList';
import BookingDetail from './pages/BookingDetail';
import ManualRegistrationDrawer from './pages/ManualRegistrationDrawer';
import TournamentsList from './pages/TournamentsList';
import CreateTournamentDrawer from './pages/CreateTournamentDrawer';
import TournamentDetail from './pages/TournamentDetail';
import QuizzesList from './pages/QuizzesList';
import QuizDrawer from './pages/QuizDrawer';
import QuizBuilder from './pages/QuizBuilder';
import QuizRoundEditor from './pages/QuizRoundEditor';
import QuizResultsPage from './pages/QuizResultsPage';
const QuizLive = lazy(() => import('./pages/QuizLive'));
import CorporateLeads from './pages/CorporateLeads';
import CorporateShowcase from './pages/CorporateShowcase';
import CalendarSettings from './pages/CalendarSettings';
import InstagramInbox from './pages/InstagramInbox';
import InstagramAnswers from './pages/InstagramAnswers';
import InstagramSettings from './pages/InstagramSettings';
import InstagramDetails from './pages/InstagramDetails';
import InstagramTry from './pages/InstagramTry';
// People room
import PeopleRoom from './pages/PeopleRoom';
import UsersList from './pages/UsersList';
import PersonDetail from './pages/PersonDetail';
import UserDrawer from './pages/UserDrawer';
import GuildList from './pages/GuildList';
import SellGuildPage from './pages/SellGuildPage';
import GuildDrawer from './pages/GuildDrawer';
import CommunityHosts from './pages/CommunityHosts';
import Waitlist from './pages/Waitlist';
import Leads from './pages/Leads';
import Giveaways from './pages/Giveaways';
// Money room
import MoneyOverview from './pages/MoneyOverview';
import PaymentsList from './pages/PaymentsList';
import PaymentDetail from './pages/PaymentDetail';
import MoneyLedger from './pages/MoneyLedger';
import FinanceTransactionDrawer from './pages/FinanceTransactionDrawer';
import GuildPlans from './pages/GuildPlans';
import GuildPlanDrawer from './pages/GuildPlanDrawer';
import GuildPromoDrawer from './pages/GuildPromoDrawer';
import MoneySettings from './pages/MoneySettings';
// Library room
import GamesList from './pages/GamesList';
import GameDetail from './pages/GameDetail';
import GameDrawer from './pages/GameDrawer';
import WhoHasWhatPage from './pages/WhoHasWhatPage';
// Partner app
import GuestApp from './GuestApp';
import { WhoAmIProvider } from './lib/whoami';
import { Toaster } from '@/components/ui/sonner';

/** Preserves query string on legacy redirects (e.g. /games?owned_by=Alice → /library?owned_by=Alice). */
function LegacyRedirect({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
}

function LegacyIdRedirect({ prefix, suffix = '' }: { prefix: string; suffix?: string }) {
  const { id, planId } = useParams();
  const { search } = useLocation();
  const param = id ?? planId ?? '';
  return <Navigate to={`${prefix}/${encodeURIComponent(param)}${suffix}${search}`} replace />;
}

function AdminRoutes() {
  return (
    <Routes>
      {/* Host controls fill the screen: no menu to tap by accident mid-quiz. */}
      <Route path="/events/quizzes/:id/live" element={<Suspense fallback={null}><QuizLive /></Suspense>} />
      <Route element={<Layout />}>
        {/* Home */}
        <Route path="/" element={<Dashboard />} />
        <Route
          path="/ask"
          element={
            <Suspense fallback={<div className="p-6 text-sm text-[#5E574C]">Loading Ask AI…</div>}>
              <AskAI />
            </Suspense>
          }
        />

        {/* Room 1: Events */}
        <Route path="/events" element={<EventsList />} />
        <Route path="/events/new" element={<><EventsList /><EventDrawer mode="create" /></>} />
        <Route path="/events/past" element={<PastEventsList />} />
        <Route path="/events/corporate" element={<CorporateLeads />} />
        <Route path="/events/corporate/showcase" element={<CorporateShowcase />} />
        <Route path="/events/calendar" element={<CalendarSettings />} />
        <Route path="/events/tournaments" element={<TournamentsList />} />
        <Route path="/events/tournaments/new" element={<><TournamentsList /><CreateTournamentDrawer /></>} />
        <Route path="/events/tournaments/:id" element={<TournamentDetail />} />
        <Route path="/events/quizzes" element={<QuizzesList />} />
        <Route path="/events/quizzes/new" element={<><QuizzesList /><QuizDrawer mode="create" /></>} />
        <Route path="/events/quizzes/:id" element={<QuizBuilder />} />
        <Route path="/events/quizzes/:id/details" element={<><QuizBuilder /><QuizDrawer mode="edit" /></>} />
        <Route path="/events/quizzes/:id/rounds/:roundId" element={<QuizRoundEditor />} />
        <Route path="/events/quizzes/:id/results" element={<QuizResultsPage />} />
        <Route path="/events/:id" element={<EventDetail />} />
        <Route path="/events/:id/edit" element={<><EventDetail /><EventDrawer mode="edit" /></>} />
        <Route path="/events/:id/guests" element={<EventGuestsPage />} />

        <Route path="/bookings" element={<RegistrationsList />} />
        <Route path="/bookings/new" element={<><RegistrationsList /><ManualRegistrationDrawer /></>} />
        <Route path="/bookings/host" element={<><RegistrationsList /><ManualRegistrationDrawer mode="host" /></>} />
        <Route path="/bookings/:id" element={<BookingDetail />} />

        {/* Room 2: People */}
        <Route path="/people" element={<PeopleRoom />} />
        <Route path="/people/everyone" element={<UsersList />} />
        <Route path="/people/guild" element={<GuildList />} />
        <Route path="/people/guild/new" element={<><GuildList /><SellGuildPage /></>} />
        <Route path="/people/guild/:id" element={<><GuildList /><GuildDrawer /></>} />
        <Route path="/people/guild/:id/user" element={<><GuildList /><GuildDrawer /><UserDrawer /></>} />
        <Route path="/people/hosts" element={<CommunityHosts />} />
        <Route path="/people/waitlist" element={<Waitlist />} />
        <Route path="/people/drop-offs" element={<Leads />} />
        <Route path="/people/giveaways" element={<Giveaways />} />
        <Route path="/people/instagram" element={<InstagramInbox />} />
        <Route path="/people/instagram/answers" element={<InstagramAnswers />} />
        <Route path="/people/instagram/settings" element={<InstagramSettings />} />
        <Route path="/people/instagram/details" element={<InstagramDetails />} />
        <Route path="/people/instagram/try" element={<InstagramTry />} />
        <Route path="/people/:id" element={<PersonDetail />} />

        {/* Room 3: Money */}
        <Route path="/money" element={<MoneyOverview />} />
        <Route path="/money/payments" element={<PaymentsList />} />
        <Route path="/money/payments/:id" element={<PaymentDetail />} />
        <Route path="/money/ledger" element={<MoneyLedger />} />
        <Route path="/money/ledger/new" element={<><MoneyLedger /><FinanceTransactionDrawer /></>} />
        <Route path="/money/ledger/:id" element={<><MoneyLedger /><FinanceTransactionDrawer /></>} />
        <Route path="/money/plans" element={<GuildPlans />} />
        <Route path="/money/plans/sales/new" element={<><GuildPlans /><GuildPromoDrawer mode="create" /></>} />
        <Route path="/money/plans/sales/:promoId" element={<><GuildPlans /><GuildPromoDrawer mode="edit" /></>} />
        <Route path="/money/plans/:planId" element={<><GuildPlans /><GuildPlanDrawer /></>} />
        <Route path="/money/settings" element={<MoneySettings />} />

        {/* Room 4: Library */}
        <Route path="/library" element={<GamesList />} />
        <Route path="/library/new" element={<><GamesList /><GameDrawer mode="create" /></>} />
        <Route path="/library/who-has-what" element={<WhoHasWhatPage />} />
        <Route path="/library/:id" element={<GameDetail />} />

        {/* Legacy route redirects so existing bookmarks keep working */}
        <Route path="/registrations" element={<LegacyRedirect to="/bookings" />} />
        <Route path="/registrations/new" element={<LegacyRedirect to="/bookings/new" />} />
        <Route path="/registrations/host" element={<LegacyRedirect to="/bookings/host" />} />
        <Route path="/registrations/:id" element={<LegacyIdRedirect prefix="/bookings" />} />
        <Route path="/tournaments" element={<LegacyRedirect to="/events/tournaments" />} />
        <Route path="/tournaments/new" element={<LegacyRedirect to="/events/tournaments/new" />} />
        <Route path="/tournaments/:id" element={<LegacyIdRedirect prefix="/events/tournaments" />} />
        <Route path="/corporate" element={<LegacyRedirect to="/events/corporate" />} />
        <Route path="/events/corporate/enquiries" element={<LegacyRedirect to="/events/corporate" />} />
        <Route path="/waitlist" element={<LegacyRedirect to="/people/waitlist" />} />
        <Route path="/leads" element={<LegacyRedirect to="/people/drop-offs" />} />
        <Route path="/giveaways" element={<LegacyRedirect to="/people/giveaways" />} />
        <Route path="/hosts" element={<LegacyRedirect to="/people/hosts" />} />
        <Route path="/users" element={<LegacyRedirect to="/people/everyone" />} />
        <Route path="/users/:id" element={<LegacyIdRedirect prefix="/people" />} />
        <Route path="/guild" element={<LegacyRedirect to="/people/guild" />} />
        <Route path="/guild/plans" element={<LegacyRedirect to="/money/plans" />} />
        <Route path="/guild/plans/:planId" element={<LegacyIdRedirect prefix="/money/plans" />} />
        <Route path="/guild/:id" element={<LegacyIdRedirect prefix="/people/guild" />} />
        <Route path="/guild/:id/user" element={<LegacyIdRedirect prefix="/people/guild" suffix="/user" />} />
        <Route path="/finance" element={<LegacyRedirect to="/money" />} />
        <Route path="/finance/new" element={<LegacyRedirect to="/money/ledger/new" />} />
        <Route path="/finance/:id" element={<LegacyIdRedirect prefix="/money/ledger" />} />
        <Route path="/games" element={<LegacyRedirect to="/library" />} />
        <Route path="/games/new" element={<LegacyRedirect to="/library/new" />} />
        <Route path="/games/:id" element={<LegacyIdRedirect prefix="/library" />} />

        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export default function App() {
  return (
    <>
      <WhoAmIProvider fallback={<div className="p-8 text-sm text-[#5E574C]">Loading…</div>}>
        {(who) => (who.role === 'guest' ? <GuestApp /> : <AdminRoutes />)}
      </WhoAmIProvider>
      <Toaster offset={{ bottom: 'var(--toast-bottom)' }} mobileOffset={{ bottom: 'var(--toast-bottom)' }} />
    </>
  );
}
