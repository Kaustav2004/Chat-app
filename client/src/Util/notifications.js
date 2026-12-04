import { toast as reactHotToast } from 'react-hot-toast';

const transientNotificationId = 'app-transient-notification';

const showTransientNotification = (method) => (message, options = {}) =>
    reactHotToast[method](message, { ...options, id: transientNotificationId });

const toast = {
    success: showTransientNotification('success'),
    error: showTransientNotification('error'),
    loading: (message, options) => reactHotToast.loading(message, options),
    dismiss: (toastId) => reactHotToast.dismiss(toastId)
};

export default toast;
