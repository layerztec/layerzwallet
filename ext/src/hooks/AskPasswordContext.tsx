import React, { createContext, ReactNode, useState } from 'react';
import { Input, Modal, WideButton } from '../pages/Popup/DesignSystem';

interface IAskPasswordContext {
  askPassword: () => Promise<string>;
}

export const AskPasswordContext = createContext<IAskPasswordContext>({
  askPassword: (): Promise<string> => Promise.reject('askPassword: this should never happen'),
});

type ResolverFunction = (resolveValue: string) => void;

/**
 * This provider provides an async function `askPassword()` that shows Dialog asking for a user password, and
 * resolved to a string that user typed.
 */
export const AskPasswordContextProvider: React.FC<{ children: ReactNode }> = (props) => {
  const [isAskingPassword, setIsAskingPassword] = useState<boolean>(false);
  const [password, setPassword] = useState<string>('');
  const [resolverFunc, setResolverFunc] = React.useState<ResolverFunction>(() => () => {});

  const askPassword = (): Promise<string> => {
    setIsAskingPassword(true);

    setTimeout(() => {
      const inputElement = document.getElementById('password-provider-input');
      if (inputElement) inputElement.focus();
    }, 0);

    return new Promise((resolve) => {
      setResolverFunc(() => resolve);
    });
  };

  const handlePasswordChange = (event: { target: { value: React.SetStateAction<string> } }) => {
    setPassword(event.target.value);
  };

  const onOkClick = async () => {
    resolverFunc(password);
    // cleanup:
    setPassword('');
    const passwordInput = document.getElementById('password-provider-input') as HTMLInputElement;
    if (passwordInput) {
      passwordInput.value = '';
    }
    setIsAskingPassword(false);
  };

  return (
    <AskPasswordContext.Provider value={{ askPassword }}>
      {props.children}
      {isAskingPassword && (
        <Modal closable={false}>
          <h2 className="lz-sheet-title" id="overlay-password-title">
            Unlock your wallet:
          </h2>
          <Input
            id="password-provider-input"
            data-testid="password-provider-input"
            aria-labelledby="overlay-password-title"
            type="password"
            name="password"
            placeholder="Type password"
            onChange={handlePasswordChange}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onOkClick();
            }}
          />
          <WideButton onClick={onOkClick}>OK</WideButton>
        </Modal>
      )}
    </AskPasswordContext.Provider>
  );
};
