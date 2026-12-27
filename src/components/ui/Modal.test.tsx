import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Modal } from './Modal';

function TestHarness() {
  const [open, setOpen] = useState<'none' | 'first' | 'second'>('none');
  const [nested, setNested] = useState(false);

  return (
    <div>
      <header data-testid="bg-header">
        <button type="button" onClick={() => setOpen('first')}>
          Open First
        </button>
        <button type="button" onClick={() => setOpen('second')}>
          Open Second
        </button>
      </header>
      <main data-testid="bg-main">
        <input aria-label="Outside input" />
      </main>
      <div role="status" data-testid="live-toast">
        Ready
      </div>

      {open === 'first' && (
        <Modal title="First Dialog" onClose={() => setOpen('none')}>
          <input aria-label="First field" />
          <button type="button" onClick={() => setNested(true)}>
            Open Nested
          </button>
          <button type="button" onClick={() => setOpen('second')}>
            Switch To Second
          </button>
          <button type="button" disabled>
            Disabled Action
          </button>
          {nested && (
            <Modal title="Nested Dialog" onClose={() => setNested(false)}>
              <button type="button">Nested Action</button>
            </Modal>
          )}
        </Modal>
      )}

      {open === 'second' && (
        <Modal title="Second Dialog" onClose={() => setOpen('none')}>
          <button type="button">Second Action</button>
        </Modal>
      )}
    </div>
  );
}

describe('Modal keyboard focus containment and background inertness', () => {
  it('traps Tab and Shift+Tab within the dialog, marks background inert, and restores focus to opener on close', () => {
    render(<TestHarness />);

    const opener = screen.getByRole('button', { name: 'Open First' });
    const bgHeader = screen.getByTestId('bg-header');
    const bgMain = screen.getByTestId('bg-main');
    const toast = screen.getByTestId('live-toast');

    opener.focus();
    expect(document.activeElement).toBe(opener);

    fireEvent.click(opener);

    const dialog = screen.getByRole('dialog', { name: 'First Dialog' });
    expect(document.activeElement).toBe(dialog);
    expect(bgHeader).toHaveAttribute('inert');
    expect(bgMain).toHaveAttribute('inert');
    expect(toast).not.toHaveAttribute('inert');

    const closeBtn = screen.getByRole('button', { name: 'Close' });
    const switchBtn = screen.getByRole('button', { name: 'Switch To Second' });

    // Tab from dialog panel itself moves to the first focusable control (Close)
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(closeBtn);

    // Shift+Tab on first focusable wraps to the last enabled focusable control (skipping disabled button)
    fireEvent.keyDown(closeBtn, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(switchBtn);

    // Tab on last focusable wraps back to the first focusable control
    fireEvent.keyDown(switchBtn, { key: 'Tab' });
    expect(document.activeElement).toBe(closeBtn);

    // Shift+Tab from dialog panel itself moves to the last focusable control
    dialog.focus();
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(switchBtn);

    // Attempted focus escape to a background control is pulled back inside the dialog
    const outsideInput = screen.getByLabelText('Outside input');
    outsideInput.focus();
    expect(dialog.contains(document.activeElement)).toBe(true);

    // Escape closes the modal, cleans up inert, and restores focus to the opener
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(bgHeader).not.toHaveAttribute('inert');
    expect(bgMain).not.toHaveAttribute('inert');
    expect(document.activeElement).toBe(opener);
  });

  it('keeps focus on the dialog panel when there are zero focusable descendants', () => {
    const onClose = vi.fn();
    render(
      <div>
        <button type="button">Outside</button>
        <Modal title="Empty Dialog" onClose={onClose}>
          <p>Static message</p>
        </Modal>
      </div>
    );

    const dialog = screen.getByRole('dialog', { name: 'Empty Dialog' });
    const closeBtn = screen.getByRole('button', { name: 'Close' }) as HTMLButtonElement;
    closeBtn.disabled = true;

    dialog.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(dialog);

    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(dialog);
  });

  it('cleans up background inert reliably across nested modals and rapid modal transitions', () => {
    render(<TestHarness />);

    const opener = screen.getByRole('button', { name: 'Open First' });
    const bgHeader = screen.getByTestId('bg-header');
    const bgMain = screen.getByTestId('bg-main');

    opener.focus();
    fireEvent.click(opener);
    expect(bgHeader).toHaveAttribute('inert');
    expect(bgMain).toHaveAttribute('inert');

    // Open a nested modal inside First Dialog
    const openNestedBtn = screen.getByRole('button', { name: 'Open Nested' });
    openNestedBtn.focus();
    fireEvent.click(openNestedBtn);

    const nestedDialog = screen.getByRole('dialog', { name: 'Nested Dialog' });
    expect(document.activeElement).toBe(nestedDialog);
    expect(bgHeader).toHaveAttribute('inert');

    // Escape closes ONLY the topmost nested modal and leaves First Dialog + background inert intact
    fireEvent.keyDown(nestedDialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Nested Dialog' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'First Dialog' })).toBeInTheDocument();
    expect(bgHeader).toHaveAttribute('inert');
    expect(bgMain).toHaveAttribute('inert');
    expect(document.activeElement).toBe(openNestedBtn);

    // Rapidly switch from First Dialog directly to Second Dialog in one render
    fireEvent.click(screen.getByRole('button', { name: 'Switch To Second' }));
    const secondDialog = screen.getByRole('dialog', { name: 'Second Dialog' });
    expect(document.activeElement).toBe(secondDialog);
    expect(bgHeader).toHaveAttribute('inert');
    expect(bgMain).toHaveAttribute('inert');

    // Closing Second Dialog removes all inert locks cleanly
    fireEvent.keyDown(secondDialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(bgHeader).not.toHaveAttribute('inert');
    expect(bgMain).not.toHaveAttribute('inert');
  });
});
