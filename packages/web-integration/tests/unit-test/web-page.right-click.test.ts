import { commonWebActionsForWebPage } from '@/web-page';
import { expect, it, rs } from '@rstest/core';

it('dispatches RightClick at the resolved center with the right mouse button', async () => {
  const click = rs.fn();
  const actions = commonWebActionsForWebPage(
    { mouse: { click } } as any,
    false,
  );
  const action = actions.find(({ name }) => name === 'RightClick');
  expect(action).toBeDefined();
  await action!.call({ locate: { center: [150, 250] } }, {} as any);
  expect(click).toHaveBeenCalledWith(150, 250, { button: 'right' });
});
