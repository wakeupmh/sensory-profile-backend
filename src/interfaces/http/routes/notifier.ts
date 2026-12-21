import { PushNotifier } from '../../../application/services/PushNotifier';
import { userProfileRepository } from './notificationPreferencesRoutes';
import { pushSubscriptionRepository, webPushService } from './pushSubscriptionRoutes';

export const pushNotifier = new PushNotifier(pushSubscriptionRepository, webPushService, userProfileRepository);
