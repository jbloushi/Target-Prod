import React from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Header, RolePreviewBanner } from '../../ui';
import { useAuth } from '../../context/AuthContext';
import Footer from './Footer';

/**
 * Layout Component — Target Logistics Global Operating System
 * Full-width top-navigation canvas layout without sidebar constraints.
 */
const Layout = () => {
    const { pathname } = useLocation();
    const { isRealAdmin = false, isPreviewingRole = false } = useAuth() || {};
    const isSupportWorkspace = pathname.startsWith('/support-v2');
    const showPreviewBanner = Boolean(isRealAdmin && isPreviewingRole);

    return (
        <div className={`${isSupportWorkspace ? 'h-dvh overflow-hidden' : 'min-h-screen'} flex flex-col bg-base-200/50 dark:bg-slate-900 bg-target-pattern transition-colors duration-300 overflow-x-clip`}>
            {/* Master Top Navigation Bar */}
            <Header />

            {/* In-flow Role Preview Banner when Admin is previewing another role */}
            <RolePreviewBanner variant="layout" />

            {/* Main Content Area */}
            <main className={isSupportWorkspace
                ? `flex-1 min-h-0 w-full max-w-none mx-0 ${showPreviewBanner ? 'pt-0' : 'pt-16'} overflow-hidden`
                : `flex-grow ${showPreviewBanner ? 'pt-4' : 'pt-20'} px-4 sm:px-6 lg:px-8 max-w-[1800px] w-full mx-auto`}>
                {isSupportWorkspace ? <Outlet /> : <div className="pb-12"><Outlet /></div>}
            </main>

            {/* Global Footer */}
            {!isSupportWorkspace && <Footer />}
        </div>
    );
};

export default Layout;
