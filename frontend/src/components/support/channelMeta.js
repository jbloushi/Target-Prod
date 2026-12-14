export const CHANNEL_META = {
    whatsapp: {
        labelEn: 'WhatsApp',
        labelAr: 'واتساب',
        icon: 'chat',
        dotBg: 'bg-emerald-500',
        activeBg: 'bg-emerald-600 text-white',
        softBadge: 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
    },
    instagram: {
        labelEn: 'Instagram',
        labelAr: 'إنستغرام',
        icon: 'photo_camera',
        dotBg: 'bg-pink-500',
        activeBg: 'bg-pink-600 text-white',
        softBadge: 'bg-pink-50 dark:bg-pink-950/60 text-pink-700 dark:text-pink-300 border-pink-200 dark:border-pink-800/60'
    },
    facebook: {
        labelEn: 'Messenger',
        labelAr: 'ماسنجر',
        icon: 'forum',
        dotBg: 'bg-blue-500',
        activeBg: 'bg-blue-600 text-white',
        softBadge: 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/60'
    },
    web_widget: {
        labelEn: 'Web Chat',
        labelAr: 'دردشة الموقع',
        icon: 'language',
        dotBg: 'bg-indigo-500',
        activeBg: 'bg-indigo-600 text-white',
        softBadge: 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
    },
    email: {
        labelEn: 'Email',
        labelAr: 'البريد الإلكتروني',
        icon: 'mail',
        dotBg: 'bg-amber-500',
        activeBg: 'bg-amber-600 text-white',
        softBadge: 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
    },
    telegram: {
        labelEn: 'Telegram',
        labelAr: 'تيليجرام',
        icon: 'send',
        dotBg: 'bg-sky-500',
        activeBg: 'bg-sky-600 text-white',
        softBadge: 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/60'
    },
    sms: {
        labelEn: 'SMS',
        labelAr: 'رسالة نصية',
        icon: 'sms',
        dotBg: 'bg-teal-500',
        activeBg: 'bg-teal-600 text-white',
        softBadge: 'bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 border-teal-200 dark:border-teal-800/60'
    },
    api: {
        labelEn: 'API',
        labelAr: 'واجهة برمجية',
        icon: 'webhook',
        dotBg: 'bg-slate-500',
        activeBg: 'bg-slate-700 text-white',
        softBadge: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
    },
    other: {
        labelEn: 'Channel',
        labelAr: 'قناة',
        icon: 'hub',
        dotBg: 'bg-slate-500',
        activeBg: 'bg-slate-700 text-white',
        softBadge: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
    }
};

export function getChannelMeta(channelType) {
    return CHANNEL_META[channelType] || CHANNEL_META.whatsapp;
}
