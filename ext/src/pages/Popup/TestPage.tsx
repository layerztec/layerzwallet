import React from 'react';
import { Link, useNavigate } from 'react-router';

import { Screen } from '../../components/Screen';

const TestPage: React.FC = () => {
  const navigate = useNavigate();

  return (
    <Screen title="Test Page" onBackPress={() => navigate('/')}>
      <p className="lz-text">Onboarded!</p>
      <p className="lz-text">
        <Link className="lz-link" to="/diagnostics">
          Diagnostics
        </Link>
      </p>
    </Screen>
  );
};

export default TestPage;
