import * as cells from './cellGroups';
import * as events from './events';
import * as tickets from './tickets';
import { eventPagesHandler } from './eventPages';
import { eventCommerceHandler } from './eventCommerce';
import { eventPlatformHandler } from './eventPlatform';
import { eventReceiversHandler } from './eventReceivers';
import { eventFinanceHandler } from './eventFinance';
import { createDomainApiHandler, DomainRouteMap } from './domainApiRouter';

export const communityApiRoutes: DomainRouteMap = {
  'ANY /EVENT-FINANCE/{PROXY+}': eventFinanceHandler,
  'POST /EVENT-PAYMENTS/RECIPIENTS/{ORGANIZATIONID}/{RECIPIENTID}/WEBHOOK': eventCommerceHandler,
  'ANY /EVENT-RECIPIENTS': eventReceiversHandler,
  'ANY /EVENT-RECIPIENTS/{PROXY+}': eventReceiversHandler,
  'ANY /EVENT-PLATFORM/SETTINGS': eventPlatformHandler,
  'ANY /PUBLIC/EVENTS/{PROXY+}': eventPagesHandler,
  'ANY /EVENTS/{ID}/PAGE': eventPagesHandler,
  'ANY /EVENTS/{ID}/PAGE/{PROXY+}': eventPagesHandler,
  'GET /EVENTS/{ID}/OFFERS': eventCommerceHandler,
  'GET /EVENTS/{ID}/ORDERS': eventCommerceHandler,
  'ANY /EVENT-ORDERS': eventCommerceHandler,
  'ANY /EVENT-ORDERS/{PROXY+}': eventCommerceHandler,
  'ANY /EVENT-CARAVANS': eventCommerceHandler,
  'ANY /EVENT-CARAVANS/{PROXY+}': eventCommerceHandler,
  'ANY /EVENT-TRANSFERS/{PROXY+}': eventCommerceHandler,
  'POST /EVENT-PAYMENTS/WEBHOOK/{RECEIVERID}': eventCommerceHandler,
  'GET /CELL-GROUPS': cells.getGroups,
  'POST /CELL-GROUPS': cells.createOrUpdateGroup,
  'GET /CELL-GROUPS/{ID}': cells.getGroup,
  'DELETE /CELL-GROUPS/{ID}': cells.deleteGroup,
  'POST /CELL-GROUPS/{ID}/EVALUATE-REQUEST': cells.evaluateRequest,
  'POST /CELL-GROUPS/{ID}/JOIN-REQUESTS/{USERID}': cells.evaluateJoinRequest,
  'POST /CELL-GROUPS/{ID}/MEMBERS': cells.addMember,
  'DELETE /CELL-GROUPS/{ID}/MEMBERS/{MEMBERID}': cells.removeMember,
  'POST /CELL-GROUPS/{ID}/MEETINGS': cells.recordMeeting,
  'GET /CELL-GROUPS/{ID}/MEETINGS': cells.getCellMeetings,
  'GET /CELL-GROUPS/{ID}/MEETINGS/{MEETINGID}': cells.getCellMeetingDetails,
  'GET /EVENTS': events.getEvents,
  'GET /EVENTS/{ID}': events.getEventById,
  'POST /EVENTS': events.createOrUpdateEvent,
  'DELETE /EVENTS/{ID}': events.deleteEvent,
  'POST /TICKETS/CHECKOUT': tickets.checkout,
  'GET /TICKETS/ME': tickets.myTickets,
  'POST /TICKETS/SCAN': tickets.scanTicket,
  'GET /TICKETS/{ID}/PASS': tickets.getTicketPass,
  'GET /TICKETS/{ID}/CALENDAR.ICS': tickets.getTicketCalendar
};

export const communityApiHandler = createDomainApiHandler(communityApiRoutes);
