import { FORMER_STAFF_SEGMENTS } from '@bsp/shared/surfaces';
import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router';

/*
 * PUBLIC website (apps/public-web, its own origin; docs/10-PUBLIC-AND-STAFF-APPS.md): landing and
 * services, quotation request, contact, training and registration, submission confirmation. There is
 * no sign-in, no session and no staff route here. Former staff addresses (bookmarks from when one app
 * served both) show a "staff application moved" page, which never redirects automatically; any other
 * unknown address is not found. No link is ever built from query input.
 */
const v = (name: string) => () => import(`./views/${name}.vue`);

const routes: RouteRecordRaw[] = [
  { path: '/', name: 'landing', component: v('LandingView') },
  { path: '/inquiry', name: 'public-inquiry', component: v('PublicInquiryView') },
  { path: '/contact', name: 'public-contact', component: v('PublicContactView') },
  { path: '/training', name: 'public-training', component: v('PublicTrainingView') },
  { path: '/training/:id', name: 'public-training-register', component: v('PublicTrainingRegisterView') },
  { path: '/submitted', name: 'public-submitted', component: v('PublicSubmittedView') },
  // Former staff addresses on this origin.
  { path: `/:segment(${FORMER_STAFF_SEGMENTS.join('|')})/:rest(.*)*`, name: 'staff-moved', component: v('StaffMovedView') },
  { path: '/:rest(.*)*', name: 'not-found', component: v('NotFoundView') },
];

export const router = createRouter({
  history: createWebHistory(),
  routes,
  // Landing-page anchors (#services…) scroll into view below the sticky header; other pages open at the top.
  scrollBehavior: (to, _from, saved) => saved ?? (to.hash ? { el: to.hash, top: 80 } : { top: 0 }),
});
