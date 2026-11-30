import { useRouter } from 'expo-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { RematchButton } from '../src/components/RematchButton';
import { useSession } from '../src/lib/session';

jest.mock('expo-router', () => ({ useRouter: jest.fn() }));
jest.mock('../src/lib/session', () => ({ useSession: jest.fn() }));

const router = { push: jest.fn(), replace: jest.fn() };
const challenges = { rematch: jest.fn(), accept: jest.fn(), get: jest.fn() };

beforeEach(() => {
  jest.clearAllMocks();
  (useRouter as jest.Mock).mockReturnValue(router);
  (useSession as jest.Mock).mockReturnValue({ api: { challenges }, user: { id: 'me' } });
});

const invite = { code: 'ABC234', status: 'pending', hostUserId: 'them', stakeAmount: '50000000', gameSessionId: null };

describe('rematch button', () => {
  it("accepts the opponent's rematch in one tap at the stake shown", async () => {
    challenges.rematch.mockResolvedValue(invite);
    challenges.accept.mockResolvedValue({ gameSessionId: 's2', wagerId: 'w2' });

    render(<RematchButton sessionId="s1" stakeAmount="50000000" />);
    fireEvent.press(screen.getByLabelText('Rematch for 5.0 test tokens each'));

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/match/s2'));
    expect(challenges.accept).toHaveBeenCalledWith('ABC234');
  }, 20_000);

  it('asks first when the stake differs from the one shown', async () => {
    challenges.rematch.mockResolvedValue(invite);

    render(<RematchButton sessionId="s1" stakeAmount={null} />);
    fireEvent.press(screen.getByLabelText('Rematch'));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/challenge/ABC234'));
    expect(challenges.accept).not.toHaveBeenCalled();
  });
});
