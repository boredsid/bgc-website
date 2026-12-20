import { Routes, Route, Navigate } from 'react-router-dom';
import GuestLayout from './components/GuestLayout';
import PartnerEventView from './pages/PartnerEventView';
import RegistrationDrawer from './pages/RegistrationDrawer';
import ManualRegistrationDrawer from './pages/ManualRegistrationDrawer';
import Leads from './pages/Leads';
import Waitlist from './pages/Waitlist';

export default function GuestApp() {
  return (
    <Routes>
      <Route element={<GuestLayout />}>
        <Route path="/" element={<PartnerEventView />} />
        <Route path="/bookings/new" element={<><PartnerEventView /><ManualRegistrationDrawer /></>} />
        <Route path="/bookings/:id" element={<><PartnerEventView /><RegistrationDrawer /></>} />
        <Route path="/registrations" element={<Navigate to="/" replace />} />
        <Route path="/registrations/new" element={<><PartnerEventView /><ManualRegistrationDrawer /></>} />
        <Route path="/registrations/:id" element={<><PartnerEventView /><RegistrationDrawer /></>} />
        <Route path="/waitlist" element={<Waitlist />} />
        <Route path="/drop-offs" element={<Leads />} />
        <Route path="/leads" element={<Leads />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
