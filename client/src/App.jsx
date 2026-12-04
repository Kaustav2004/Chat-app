import { useEffect, useState } from 'react';
import AuthPage from './Components/AuthPage';
import { Route,Routes,useNavigate,Navigate } from 'react-router-dom';
import ChatPage from './Components/ChatPage';
import UpdateProfile from './Components/UpdateProfile';
import { getEmailFromToken } from './Util/JwtDecode';
import toast from 'react-hot-toast';
import ResetPassword from './Components/ResetPassword';
import { installGlobalErrorLogging } from './Util/logger';
import { AUTH_SESSION_EXPIRED_EVENT } from './Util/authenticatedFetch';

const App = () => {
  const infoEmail = getEmailFromToken();
  const init = infoEmail ? infoEmail :'';
  const [emailId, setemailId] = useState(init);
  const navigate = useNavigate();
  const logOutHandler = () => {
    localStorage.removeItem('token');
    localStorage.removeItem(`${emailId}`);
    navigate('/auth');
    setemailId('');
    toast.success('LogOut Successfully');
  }
  useEffect(() => {
    const response = getEmailFromToken();
    setemailId(response);
  }, [])
  useEffect(() => installGlobalErrorLogging(), []);
  useEffect(() => {
    const handleExpiredSession = () => {
      if (!localStorage.getItem('token')) return;
      localStorage.removeItem('token');
      setemailId('');
      navigate('/auth', { replace: true });
      toast.error('Your session has expired or is no longer valid. Please log in again.');
    };

    window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, handleExpiredSession);
    return () => window.removeEventListener(AUTH_SESSION_EXPIRED_EVENT, handleExpiredSession);
  }, [navigate]);
  
  return (
      
    <Routes>

      <Route 
        path="/auth" 
        element={
          emailId ? <Navigate to={`/chat/${emailId}`} replace /> : <AuthPage setemailId={setemailId} />
        } 
      />

      <Route 
        path="/chat/:emailId" 
        element={
          emailId ? <ChatPage emailIdCurr={emailId} logOutHandler={logOutHandler}/> : <Navigate to={'/auth'} replace /> 
        } 
      />

      <Route 
        path="/:emailId/updateDetails" 
        element={
          emailId ? <UpdateProfile emailIdCurr={emailId}/> : <Navigate to={'/auth'} replace /> 
        } 
      />

      <Route 
        path="/resetPassWord/:type"
        element={<ResetPassword/>}
      />

      <Route path="*" element={  emailId ? <Navigate to={`/chat/${emailId}`} replace /> : <Navigate to={'/auth'} replace /> } />

    </Routes>
  );
};

export default App;
