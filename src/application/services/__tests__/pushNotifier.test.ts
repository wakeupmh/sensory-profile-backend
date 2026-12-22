import { PushNotifier } from '../PushNotifier';
import { PushSubscriptionGoneError } from '../../../infrastructure/push/WebPushService';

const sub = { getId: () => 's1', getEndpoint: () => 'https://push.example/1', getP256dhKey: () => 'p', getAuthKey: () => 'a' };
const setup = (over: { calm?: boolean; key?: string | null; send?: jest.Mock } = {}) => {
  const send = over.send ?? jest.fn().mockResolvedValue(undefined);
  const deleteById = jest.fn().mockResolvedValue(undefined);
  const notifier = new PushNotifier(
    { findByUser: jest.fn().mockResolvedValue([sub]), deleteById } as never,
    { send, getPublicKey: () => (over.key === undefined ? 'k' : over.key) } as never,
    { findByUserId: jest.fn().mockResolvedValue({ isCalm: () => Boolean(over.calm) }) } as never,
  );
  return { notifier, send, deleteById };
};
const payload = { title: 'Vela', body: 'x' };

test('delivers to the person devices', async () => {
  const { notifier, send } = setup();
  await notifier.notify('u', payload);
  expect(send).toHaveBeenCalledTimes(1);
});
test('stays silent on a hard day and when push is not configured', async () => {
  for (const s of [setup({ calm: true }), setup({ key: null })]) {
    await s.notifier.notify('u', payload);
    expect(s.send).not.toHaveBeenCalled();
  }
});
test('never throws: a gone device is dropped, other failures are swallowed', async () => {
  const gone = setup({ send: jest.fn().mockRejectedValue(new PushSubscriptionGoneError()) });
  await gone.notifier.notify('u', payload);
  expect(gone.deleteById).toHaveBeenCalledWith('s1');
  const broken = setup({ send: jest.fn().mockRejectedValue(new Error('down')) });
  await expect(broken.notifier.notify('u', payload)).resolves.toBeUndefined();
});
test('a hanging push service does not hold the reply', async () => {
  jest.useFakeTimers();
  const { notifier } = setup({ send: jest.fn(() => new Promise(() => undefined)) });
  const done = notifier.notify('u', payload);
  await jest.advanceTimersByTimeAsync(3001);
  await expect(done).resolves.toBeUndefined();
  jest.useRealTimers();
});
