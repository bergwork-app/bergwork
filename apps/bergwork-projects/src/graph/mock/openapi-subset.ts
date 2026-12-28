// Erzeugt von mock-graph/extract-openapi.py – nicht von Hand ändern.
// Teilmenge der offiziellen Microsoft-Graph-API-Beschreibung für die von Bergwork genutzten Anfragen.
/* eslint-disable */
export const OPENAPI_SUBSET: OpenApiSubset = {
 "pathAddressed": [
  "/drives/{drive-id}/items/{driveItem-id}",
  "/drives/{drive-id}/root",
  "/drives/{drive-id}/special/{driveItem-id}",
  "/sites/{site-id}"
 ],
 "paths": {
  "/chats": {
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.chat"
    },
    "summary": "Create chat"
   }
  },
  "/chats/{chat-id}": {
   "patch": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.chat"
    },
    "summary": "Update chat"
   }
  },
  "/chats/{chat-id}/markChatReadForUser": {
   "post": {
    "body": {
     "contentType": "application/json",
     "inline": {
      "user": "microsoft.graph.teamworkUserIdentity"
     },
     "open": false
    },
    "summary": "Invoke action markChatReadForUser"
   }
  },
  "/chats/{chat-id}/markChatUnreadForUser": {
   "post": {
    "body": {
     "contentType": "application/json",
     "inline": {
      "lastMessageReadDateTime": null,
      "user": "microsoft.graph.teamworkUserIdentity"
     },
     "open": false
    },
    "summary": "Invoke action markChatUnreadForUser"
   }
  },
  "/chats/{chat-id}/members": {
   "get": {
    "body": null,
    "summary": "List conversationMembers"
   }
  },
  "/chats/{chat-id}/messages": {
   "get": {
    "body": null,
    "summary": "List messages in a chat"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.chatMessage"
    },
    "summary": "Send message in a chat"
   }
  },
  "/chats/{chat-id}/messages/{chatMessage-id}": {
   "patch": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.chatMessage"
    },
    "summary": "Update the navigation property messages in chats"
   }
  },
  "/chats/{chat-id}/messages/{chatMessage-id}/hostedContents/{chatMessageHostedContent-id}/$value": {
   "get": {
    "body": null,
    "summary": "List hostedContents"
   }
  },
  "/chats/{chat-id}/pinnedMessages": {
   "get": {
    "body": null,
    "summary": "List pinnedChatMessages in a chat"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.pinnedChatMessageInfo"
    },
    "summary": "Pin a message in a chat"
   }
  },
  "/chats/{chat-id}/pinnedMessages/{pinnedChatMessageInfo-id}": {
   "delete": {
    "body": null,
    "summary": "Unpin a message from a chat"
   }
  },
  "/drives/{drive-id}": {
   "get": {
    "body": null,
    "summary": "Get entity from drives by key"
   }
  },
  "/drives/{drive-id}/items/{driveItem-id}": {
   "delete": {
    "body": null,
    "summary": "Delete navigation property items for drives"
   },
   "get": {
    "body": null,
    "summary": "Get items from drives"
   },
   "patch": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.driveItem"
    },
    "summary": "Update the navigation property items in drives"
   }
  },
  "/drives/{drive-id}/items/{driveItem-id}/children": {
   "get": {
    "body": null,
    "summary": "List children of a driveItem"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.driveItem"
    },
    "summary": "Create new navigation property to children for drives"
   }
  },
  "/drives/{drive-id}/items/{driveItem-id}/content": {
   "get": {
    "body": null,
    "summary": "Get content for the navigation property items from drives"
   }
  },
  "/drives/{drive-id}/items/{driveItem-id}/invite": {
   "post": {
    "body": {
     "contentType": "application/json",
     "inline": {
      "expirationDateTime": null,
      "message": null,
      "password": null,
      "recipients": "microsoft.graph.driveRecipient",
      "requireSignIn": null,
      "retainInheritedPermissions": null,
      "roles": null,
      "sendInvitation": null
     },
     "open": false
    },
    "summary": "Invoke action invite"
   }
  },
  "/drives/{drive-id}/items/{driveItem-id}/permissions": {
   "get": {
    "body": null,
    "summary": "Get permissions from drives"
   }
  },
  "/drives/{drive-id}/root": {
   "get": {
    "body": null,
    "summary": "Get root from drives"
   }
  },
  "/drives/{drive-id}/search(q='{q}')": {
   "get": {
    "body": null,
    "summary": "Invoke function search"
   }
  },
  "/drives/{drive-id}/special/{driveItem-id}": {
   "get": {
    "summary": "Get special from drives"
   }
  },
  "/groups/{group-id}/onenote/notebooks": {
   "get": {
    "body": null,
    "summary": "Get notebooks from groups"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.notebook"
    },
    "summary": "Create new navigation property to notebooks for groups"
   }
  },
  "/groups/{group-id}/onenote/notebooks/{notebook-id}/sections": {
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.onenoteSection"
    },
    "summary": "Create new navigation property to sections for groups"
   }
  },
  "/groups/{group-id}/onenote/pages/{onenotePage-id}/content": {
   "get": {
    "body": null,
    "summary": "Get content for the navigation property pages from groups"
   }
  },
  "/groups/{group-id}/onenote/sections/{onenoteSection-id}/pages": {
   "get": {
    "body": null,
    "summary": "Get pages from groups"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.onenotePage"
    },
    "summary": "Create new navigation property to pages for groups"
   }
  },
  "/groups/{group-id}/planner/plans": {
   "get": {
    "body": null,
    "summary": "List plans"
   }
  },
  "/me": {
   "get": {
    "body": null,
    "summary": "Get a user"
   }
  },
  "/me/calendar": {
   "get": {
    "body": null,
    "summary": "Get calendar"
   }
  },
  "/me/calendar/getSchedule": {
   "post": {
    "body": {
     "contentType": "application/json",
     "inline": {
      "AvailabilityViewInterval": null,
      "EndTime": "microsoft.graph.dateTimeTimeZone",
      "Schedules": null,
      "StartTime": "microsoft.graph.dateTimeTimeZone"
     },
     "open": false
    },
    "summary": "Invoke action getSchedule"
   }
  },
  "/me/calendarView": {
   "get": {
    "body": null,
    "summary": "List calendarView"
   }
  },
  "/me/calendarView/delta()": {
   "get": {
    "body": null,
    "summary": "Invoke function delta"
   }
  },
  "/me/calendars": {
   "get": {
    "body": null,
    "summary": "List calendars"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.calendar"
    },
    "summary": "Create calendar"
   }
  },
  "/me/calendars/{calendar-id}/calendarView/delta()": {
   "get": {
    "body": null,
    "summary": "Invoke function delta"
   }
  },
  "/me/calendars/{calendar-id}/events": {
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.event"
    },
    "summary": "Create event"
   }
  },
  "/me/chats": {
   "get": {
    "body": null,
    "summary": "Get chats from me"
   }
  },
  "/me/contactFolders": {
   "get": {
    "body": null,
    "summary": "List contactFolders"
   }
  },
  "/me/contactFolders/{contactFolder-id}/childFolders": {
   "get": {
    "body": null,
    "summary": "List childFolders"
   }
  },
  "/me/contactFolders/{contactFolder-id}/contacts": {
   "get": {
    "body": null,
    "summary": "List contacts"
   }
  },
  "/me/contacts": {
   "get": {
    "body": null,
    "summary": "List contacts"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.contact"
    },
    "summary": "Create contact"
   }
  },
  "/me/contacts/{contact-id}": {
   "delete": {
    "body": null,
    "summary": "Delete contact"
   },
   "patch": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.contact"
    },
    "summary": "Update contact"
   }
  },
  "/me/drive": {
   "get": {
    "body": null,
    "summary": "Get Drive"
   }
  },
  "/me/events": {
   "get": {
    "body": null,
    "summary": "List events"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.event"
    },
    "summary": "Create multi-value extended property"
   }
  },
  "/me/events/{event-id}": {
   "delete": {
    "body": null,
    "summary": "Delete event"
   },
   "get": {
    "body": null,
    "summary": "Get event"
   },
   "patch": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.event"
    },
    "summary": "Update event"
   }
  },
  "/me/events/{event-id}/accept": {
   "post": {
    "body": {
     "contentType": "application/json",
     "inline": {
      "Comment": null,
      "SendResponse": null
     },
     "open": false
    },
    "summary": "Invoke action accept"
   }
  },
  "/me/events/{event-id}/decline": {
   "post": {
    "body": {
     "contentType": "application/json",
     "inline": {
      "Comment": null,
      "ProposedNewTime": "microsoft.graph.timeSlot",
      "SendResponse": null
     },
     "open": false
    },
    "summary": "Invoke action decline"
   }
  },
  "/me/events/{event-id}/instances": {
   "get": {
    "body": null,
    "summary": "List instances"
   }
  },
  "/me/events/{event-id}/tentativelyAccept": {
   "post": {
    "body": {
     "contentType": "application/json",
     "inline": {
      "Comment": null,
      "ProposedNewTime": "microsoft.graph.timeSlot",
      "SendResponse": null
     },
     "open": false
    },
    "summary": "Invoke action tentativelyAccept"
   }
  },
  "/me/followedSites": {
   "get": {
    "body": null,
    "summary": "List followed sites"
   }
  },
  "/me/joinedTeams": {
   "get": {
    "body": null,
    "summary": "List joinedTeams"
   }
  },
  "/me/mailFolders": {
   "get": {
    "body": null,
    "summary": "List mailFolders"
   }
  },
  "/me/mailFolders/{mailFolder-id}": {
   "delete": {
    "body": null,
    "summary": "Delete mailFolder"
   },
   "get": {
    "body": null,
    "summary": "Get mailFolder"
   },
   "patch": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.mailFolder"
    },
    "summary": "Update mailfolder"
   }
  },
  "/me/mailFolders/{mailFolder-id}/childFolders": {
   "get": {
    "body": null,
    "summary": "List childFolders"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.mailFolder"
    },
    "summary": "Create child folder"
   }
  },
  "/me/mailFolders/{mailFolder-id}/messages": {
   "get": {
    "body": null,
    "summary": "List messages"
   }
  },
  "/me/mailFolders/{mailFolder-id}/messages/delta()": {
   "get": {
    "body": null,
    "summary": "Invoke function delta"
   }
  },
  "/me/mailFolders/{mailFolder-id}/move": {
   "post": {
    "body": {
     "contentType": "application/json",
     "inline": {
      "DestinationId": null
     },
     "open": false
    },
    "summary": "Invoke action move"
   }
  },
  "/me/mailboxSettings": {
   "get": {
    "body": null,
    "summary": "Get user mailbox settings"
   }
  },
  "/me/messages": {
   "get": {
    "body": null,
    "summary": "Get open extension"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.message"
    },
    "summary": "Create open extension"
   }
  },
  "/me/messages/{message-id}": {
   "get": {
    "body": null,
    "summary": "Get eventMessage"
   },
   "patch": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.message"
    },
    "summary": "Update eventMessage"
   }
  },
  "/me/messages/{message-id}/$value": {
   "get": {
    "body": null,
    "summary": "Get open extension"
   }
  },
  "/me/messages/{message-id}/attachments": {
   "get": {
    "body": null,
    "summary": "List attachments"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.attachment"
    },
    "summary": "Add attachment"
   }
  },
  "/me/messages/{message-id}/attachments/createUploadSession": {
   "post": {
    "body": {
     "contentType": "application/json",
     "inline": {
      "AttachmentItem": "microsoft.graph.attachmentItem"
     },
     "open": false
    },
    "summary": "Invoke action createUploadSession"
   }
  },
  "/me/messages/{message-id}/attachments/{attachment-id}": {
   "delete": {
    "body": null,
    "summary": "Delete navigation property attachments for me"
   },
   "get": {
    "body": null,
    "summary": "Get attachment"
   }
  },
  "/me/messages/{message-id}/createForward": {
   "post": {
    "body": {
     "contentType": "application/json",
     "inline": {
      "Comment": null,
      "Message": "microsoft.graph.message",
      "ToRecipients": "microsoft.graph.recipient"
     },
     "open": false
    },
    "summary": "Invoke action createForward"
   }
  },
  "/me/messages/{message-id}/createReply": {
   "post": {
    "body": {
     "contentType": "application/json",
     "inline": {
      "Comment": null,
      "Message": "microsoft.graph.message"
     },
     "open": false
    },
    "summary": "Invoke action createReply"
   }
  },
  "/me/messages/{message-id}/move": {
   "post": {
    "body": {
     "contentType": "application/json",
     "inline": {
      "DestinationId": null
     },
     "open": false
    },
    "summary": "Invoke action move"
   }
  },
  "/me/messages/{message-id}/permanentDelete": {
   "post": {
    "body": null,
    "summary": "Invoke action permanentDelete"
   }
  },
  "/me/messages/{message-id}/send": {
   "post": {
    "body": null,
    "summary": "Invoke action send"
   }
  },
  "/me/onenote/notebooks": {
   "get": {
    "body": null,
    "summary": "List notebooks"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.notebook"
    },
    "summary": "Create notebook"
   }
  },
  "/me/onenote/notebooks/{notebook-id}/sections": {
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.onenoteSection"
    },
    "summary": "Create section"
   }
  },
  "/me/onenote/pages/{onenotePage-id}/content": {
   "get": {
    "body": null,
    "summary": "Get content for the navigation property pages from me"
   }
  },
  "/me/onenote/sections/{onenoteSection-id}/pages": {
   "get": {
    "body": null,
    "summary": "List pages"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.onenotePage"
    },
    "summary": "Create page"
   }
  },
  "/me/outlook/masterCategories": {
   "get": {
    "body": null,
    "summary": "List masterCategories"
   }
  },
  "/me/ownedObjects": {
   "get": {
    "body": null,
    "summary": "List ownedObjects"
   }
  },
  "/me/planner/tasks": {
   "get": {
    "body": null,
    "summary": "List tasks"
   }
  },
  "/me/todo/lists": {
   "get": {
    "body": null,
    "summary": "List lists"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.todoTaskList"
    },
    "summary": "Create todoTaskList"
   }
  },
  "/me/todo/lists/{todoTaskList-id}/tasks": {
   "get": {
    "body": null,
    "summary": "List tasks"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.todoTask"
    },
    "summary": "Create todoTask"
   }
  },
  "/me/todo/lists/{todoTaskList-id}/tasks/{todoTask-id}": {
   "delete": {
    "body": null,
    "summary": "Delete todoTask"
   },
   "patch": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.todoTask"
    },
    "summary": "Update todoTask"
   }
  },
  "/me/todo/lists/{todoTaskList-id}/tasks/{todoTask-id}/attachments": {
   "get": {
    "body": null,
    "summary": "List taskFileAttachments"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.attachmentBase"
    },
    "summary": "Create taskFileAttachment"
   }
  },
  "/me/todo/lists/{todoTaskList-id}/tasks/{todoTask-id}/attachments/createUploadSession": {
   "post": {
    "body": {
     "contentType": "application/json",
     "inline": {
      "attachmentInfo": "microsoft.graph.attachmentInfo"
     },
     "open": false
    },
    "summary": "Invoke action createUploadSession"
   }
  },
  "/me/todo/lists/{todoTaskList-id}/tasks/{todoTask-id}/attachments/{attachmentBase-id}": {
   "delete": {
    "body": null,
    "summary": "Delete taskFileAttachment"
   }
  },
  "/me/todo/lists/{todoTaskList-id}/tasks/{todoTask-id}/attachments/{attachmentBase-id}/$value": {
   "get": {
    "body": null,
    "summary": "List taskFileAttachments"
   }
  },
  "/me/todo/lists/{todoTaskList-id}/tasks/{todoTask-id}/checklistItems": {
   "get": {
    "body": null,
    "summary": "List checklistItems"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.checklistItem"
    },
    "summary": "Create checklistItem"
   }
  },
  "/me/todo/lists/{todoTaskList-id}/tasks/{todoTask-id}/checklistItems/{checklistItem-id}": {
   "delete": {
    "body": null,
    "summary": "Delete checklistItem"
   },
   "patch": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.checklistItem"
    },
    "summary": "Update checklistItem"
   }
  },
  "/me/todo/lists/{todoTaskList-id}/tasks/{todoTask-id}/linkedResources": {
   "get": {
    "body": null,
    "summary": "List linkedResources"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.linkedResource"
    },
    "summary": "Create linkedResource"
   }
  },
  "/me/todo/lists/{todoTaskList-id}/tasks/{todoTask-id}/linkedResources/{linkedResource-id}": {
   "delete": {
    "body": null,
    "summary": "Delete linkedResource"
   }
  },
  "/organization": {
   "get": {
    "body": null,
    "summary": "List organizations"
   }
  },
  "/planner/buckets": {
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.plannerBucket"
    },
    "summary": "Create plannerBucket"
   }
  },
  "/planner/buckets/{plannerBucket-id}": {
   "delete": {
    "body": null,
    "summary": "Delete plannerBucket"
   },
   "patch": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.plannerBucket"
    },
    "summary": "Update plannerbucket"
   }
  },
  "/planner/plans": {
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.plannerPlan"
    },
    "summary": "Create plannerPlan"
   }
  },
  "/planner/plans/{plannerPlan-id}": {
   "delete": {
    "body": null,
    "summary": "Delete plannerPlan"
   },
   "get": {
    "body": null,
    "summary": "Get plannerPlan"
   },
   "patch": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.plannerPlan"
    },
    "summary": "Update plannerPlan"
   }
  },
  "/planner/plans/{plannerPlan-id}/buckets": {
   "get": {
    "body": null,
    "summary": "List buckets"
   }
  },
  "/planner/plans/{plannerPlan-id}/tasks": {
   "get": {
    "body": null,
    "summary": "List tasks"
   }
  },
  "/planner/tasks": {
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.plannerTask"
    },
    "summary": "Create plannerTask"
   }
  },
  "/planner/tasks/{plannerTask-id}": {
   "delete": {
    "body": null,
    "summary": "Delete plannerTask"
   },
   "get": {
    "body": null,
    "summary": "Get plannerTask"
   },
   "patch": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.plannerTask"
    },
    "summary": "Update plannerTask"
   }
  },
  "/planner/tasks/{plannerTask-id}/details": {
   "get": {
    "body": null,
    "summary": "Get plannerTaskDetails"
   },
   "patch": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.plannerTaskDetails"
    },
    "summary": "Update plannertaskdetails"
   }
  },
  "/search/query": {
   "post": {
    "body": {
     "contentType": "application/json",
     "inline": {
      "requests": "microsoft.graph.searchRequest"
     },
     "open": false
    },
    "summary": "Invoke action query"
   }
  },
  "/shares/{sharedDriveItem-id}/driveItem": {
   "get": {
    "body": null,
    "summary": "Accessing shared DriveItems"
   }
  },
  "/shares/{sharedDriveItem-id}/driveItem/content": {
   "get": {
    "body": null,
    "summary": "Get content for the navigation property driveItem from shares"
   }
  },
  "/sites/{site-id}": {
   "get": {
    "summary": "Get a site resource"
   }
  },
  "/sites/{site-id}/drives": {
   "get": {
    "body": null,
    "summary": "Get drives from sites"
   }
  },
  "/teams/{team-id}/channels": {
   "get": {
    "body": null,
    "summary": "List channels"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.channel"
    },
    "summary": "Create channel"
   }
  },
  "/teams/{team-id}/channels/{channel-id}": {
   "delete": {
    "body": null,
    "summary": "Delete channel"
   },
   "get": {
    "body": null,
    "summary": "Get channel"
   }
  },
  "/teams/{team-id}/channels/{channel-id}/filesFolder": {
   "get": {
    "body": null,
    "summary": "Get filesFolder"
   }
  },
  "/teams/{team-id}/channels/{channel-id}/messages": {
   "get": {
    "body": null,
    "summary": "List channel messages"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.chatMessage"
    },
    "summary": "Send chatMessage in channel"
   }
  },
  "/teams/{team-id}/channels/{channel-id}/messages/{chatMessage-id}": {
   "patch": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.chatMessage"
    },
    "summary": "Update chatMessage"
   }
  },
  "/teams/{team-id}/channels/{channel-id}/messages/{chatMessage-id}/replies": {
   "get": {
    "body": null,
    "summary": "List replies"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.chatMessage"
    },
    "summary": "Reply to a message in a channel"
   }
  },
  "/teams/{team-id}/channels/{channel-id}/messages/{chatMessage-id}/replies/{chatMessage-id1}/softDelete": {
   "post": {
    "body": null,
    "summary": "Invoke action softDelete"
   }
  },
  "/teams/{team-id}/channels/{channel-id}/messages/{chatMessage-id}/setReaction": {
   "post": {
    "body": {
     "contentType": "application/json",
     "inline": {
      "reactionType": null
     },
     "open": false
    },
    "summary": "Invoke action setReaction"
   }
  },
  "/teams/{team-id}/channels/{channel-id}/messages/{chatMessage-id}/softDelete": {
   "post": {
    "body": null,
    "summary": "Invoke action softDelete"
   }
  },
  "/teams/{team-id}/members": {
   "get": {
    "body": null,
    "summary": "List members of team"
   }
  },
  "/teams/{team-id}/primaryChannel": {
   "get": {
    "body": null,
    "summary": "Get primaryChannel"
   }
  },
  "/users/{user-id}/calendar": {
   "get": {
    "body": null,
    "summary": "Get calendar from users"
   }
  },
  "/users/{user-id}/calendar/calendarView": {
   "get": {
    "body": null,
    "summary": "Get calendarView from users"
   }
  },
  "/users/{user-id}/calendarView": {
   "get": {
    "body": null,
    "summary": "Get calendarView from users"
   }
  },
  "/users/{user-id}/chats/{chat-id}/messages/{chatMessage-id}/softDelete": {
   "post": {
    "body": null,
    "summary": "Invoke action softDelete"
   }
  },
  "/users/{user-id}/contactFolders": {
   "get": {
    "body": null,
    "summary": "Get contactFolders from users"
   }
  },
  "/users/{user-id}/contacts": {
   "get": {
    "body": null,
    "summary": "Get contacts from users"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.contact"
    },
    "summary": "Create new navigation property to contacts for users"
   }
  },
  "/users/{user-id}/contacts/{contact-id}": {
   "delete": {
    "body": null,
    "summary": "Delete navigation property contacts for users"
   },
   "patch": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.contact"
    },
    "summary": "Update the navigation property contacts in users"
   }
  },
  "/users/{user-id}/events": {
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.event"
    },
    "summary": "Create new navigation property to events for users"
   }
  },
  "/users/{user-id}/events/{event-id}": {
   "get": {
    "body": null,
    "summary": "Get events from users"
   }
  },
  "/users/{user-id}/mailFolders": {
   "get": {
    "body": null,
    "summary": "Get mailFolders from users"
   }
  },
  "/users/{user-id}/mailFolders/{mailFolder-id}": {
   "delete": {
    "body": null,
    "summary": "Delete navigation property mailFolders for users"
   },
   "get": {
    "body": null,
    "summary": "Get mailFolders from users"
   },
   "patch": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.mailFolder"
    },
    "summary": "Update the navigation property mailFolders in users"
   }
  },
  "/users/{user-id}/mailFolders/{mailFolder-id}/childFolders": {
   "get": {
    "body": null,
    "summary": "Get childFolders from users"
   },
   "post": {
    "body": {
     "contentType": "application/json",
     "ref": "microsoft.graph.mailFolder"
    },
    "summary": "Create new navigation property to childFolders for users"
   }
  },
  "/users/{user-id}/mailFolders/{mailFolder-id}/messages": {
   "get": {
    "body": null,
    "summary": "Get messages from users"
   }
  },
  "/users/{user-id}/mailFolders/{mailFolder-id}/messages/delta()": {
   "get": {
    "body": null,
    "summary": "Invoke function delta"
   }
  },
  "/users/{user-id}/mailFolders/{mailFolder-id}/move": {
   "post": {
    "body": {
     "contentType": "application/json",
     "inline": {
      "DestinationId": null
     },
     "open": false
    },
    "summary": "Invoke action move"
   }
  },
  "/users/{user-id}/messages/{message-id}/attachments": {
   "get": {
    "body": null,
    "summary": "Get attachments from users"
   }
  },
  "/users/{user-id}/outlook/masterCategories": {
   "get": {
    "body": null,
    "summary": "Get masterCategories from users"
   }
  }
 },
 "schemas": {
  "ReferenceNumeric": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.aadUserConversationMember": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "email": null,
    "id": null,
    "roles": null,
    "tenantId": null,
    "user": "microsoft.graph.user",
    "userId": null,
    "visibleHistoryStartDateTime": null
   }
  },
  "microsoft.graph.accessAction": {
   "open": false,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.actionState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.activitiesContainer": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "contentActivities": "microsoft.graph.contentActivity",
    "id": null
   }
  },
  "microsoft.graph.activityHistoryItem": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "activeDurationSeconds": null,
    "activity": "microsoft.graph.userActivity",
    "createdDateTime": null,
    "expirationDateTime": null,
    "id": null,
    "lastActiveDateTime": null,
    "lastModifiedDateTime": null,
    "startedDateTime": null,
    "status": "microsoft.graph.status",
    "userTimezone": null
   }
  },
  "microsoft.graph.activityMetadata": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "activity": "microsoft.graph.userActivityType"
   }
  },
  "microsoft.graph.adhocCall": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "recordings": "microsoft.graph.callRecording",
    "transcripts": "microsoft.graph.callTranscript"
   }
  },
  "microsoft.graph.aggregationOption": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "bucketDefinition": "microsoft.graph.bucketAggregationDefinition",
    "field": null,
    "size": null
   }
  },
  "microsoft.graph.agreementAcceptance": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "agreementFileId": null,
    "agreementId": null,
    "deviceDisplayName": null,
    "deviceId": null,
    "deviceOSType": null,
    "deviceOSVersion": null,
    "expirationDateTime": null,
    "id": null,
    "recordedDateTime": null,
    "state": "microsoft.graph.agreementAcceptanceState",
    "userDisplayName": null,
    "userEmail": null,
    "userId": null,
    "userPrincipalName": null
   }
  },
  "microsoft.graph.agreementAcceptanceState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.album": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "coverImageItemId": null
   }
  },
  "microsoft.graph.allowedLobbyAdmitterRoles": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.alternativeSecurityId": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "identityProvider": null,
    "key": null,
    "type": null
   }
  },
  "microsoft.graph.appIdentity": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "appId": null,
    "displayName": null,
    "servicePrincipalId": null,
    "servicePrincipalName": null
   }
  },
  "microsoft.graph.appLogUploadState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.appRoleAssignment": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "appRoleId": null,
    "createdDateTime": null,
    "deletedDateTime": null,
    "id": null,
    "principalDisplayName": null,
    "principalId": null,
    "principalType": null,
    "resourceDisplayName": null,
    "resourceId": null
   }
  },
  "microsoft.graph.applicationMode": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.assignedLabel": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "labelId": null
   }
  },
  "microsoft.graph.assignedLicense": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "disabledPlans": null,
    "skuId": null
   }
  },
  "microsoft.graph.assignedPlan": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "assignedDateTime": null,
    "capabilityStatus": null,
    "service": null,
    "servicePlanId": null
   }
  },
  "microsoft.graph.associatedTeamInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "id": null,
    "team": "microsoft.graph.team",
    "tenantId": null
   }
  },
  "microsoft.graph.attachment": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "contentType": null,
    "id": null,
    "isInline": null,
    "lastModifiedDateTime": null,
    "name": null,
    "size": null
   }
  },
  "microsoft.graph.attachmentBase": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "contentType": null,
    "id": null,
    "lastModifiedDateTime": null,
    "name": null,
    "size": null
   }
  },
  "microsoft.graph.attachmentInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "attachmentType": "microsoft.graph.attachmentType",
    "contentType": null,
    "name": null,
    "size": null
   }
  },
  "microsoft.graph.attachmentItem": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "attachmentType": "microsoft.graph.attachmentType",
    "contentId": null,
    "contentType": null,
    "isInline": null,
    "name": null,
    "size": null
   }
  },
  "microsoft.graph.attachmentSession": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "content": null,
    "expirationDateTime": null,
    "id": null,
    "nextExpectedRanges": null
   }
  },
  "microsoft.graph.attachmentType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.attendanceInterval": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "durationInSeconds": null,
    "joinDateTime": null,
    "leaveDateTime": null
   }
  },
  "microsoft.graph.attendanceRecord": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "attendanceIntervals": "microsoft.graph.attendanceInterval",
    "emailAddress": null,
    "engagements": "microsoft.graph.meetingEngagement",
    "externalRegistrationInformation": "microsoft.graph.virtualEventExternalRegistrationInformation",
    "id": null,
    "identity": "microsoft.graph.identity",
    "registrationId": null,
    "role": null,
    "totalAttendanceInSeconds": null
   }
  },
  "microsoft.graph.attendee": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "emailAddress": "microsoft.graph.emailAddress",
    "proposedNewTime": "microsoft.graph.timeSlot",
    "status": "microsoft.graph.responseStatus",
    "type": "microsoft.graph.attendeeType"
   }
  },
  "microsoft.graph.attendeeType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.attestationLevel": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.audio": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "album": null,
    "albumArtist": null,
    "artist": null,
    "bitrate": null,
    "composers": null,
    "copyright": null,
    "disc": null,
    "discCount": null,
    "duration": null,
    "genre": null,
    "hasDrm": null,
    "isVariableBitrate": null,
    "title": null,
    "track": null,
    "trackCount": null,
    "year": null
   }
  },
  "microsoft.graph.audioConferencing": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "conferenceId": null,
    "dialinUrl": null,
    "tollFreeNumber": null,
    "tollFreeNumbers": null,
    "tollNumber": null,
    "tollNumbers": null
   }
  },
  "microsoft.graph.authentication": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "emailMethods": "microsoft.graph.emailAuthenticationMethod",
    "externalAuthenticationMethods": "microsoft.graph.externalAuthenticationMethod",
    "fido2Methods": "microsoft.graph.fido2AuthenticationMethod",
    "id": null,
    "methods": "microsoft.graph.authenticationMethod",
    "microsoftAuthenticatorMethods": "microsoft.graph.microsoftAuthenticatorAuthenticationMethod",
    "operations": "microsoft.graph.longRunningOperation",
    "passwordMethods": "microsoft.graph.passwordAuthenticationMethod",
    "phoneMethods": "microsoft.graph.phoneAuthenticationMethod",
    "platformCredentialMethods": "microsoft.graph.platformCredentialAuthenticationMethod",
    "resourceAccountKeyAuthenticationMethods": "microsoft.graph.resourceAccountKeyAuthenticationMethod",
    "softwareOathMethods": "microsoft.graph.softwareOathAuthenticationMethod",
    "temporaryAccessPassMethods": "microsoft.graph.temporaryAccessPassAuthenticationMethod",
    "windowsHelloForBusinessMethods": "microsoft.graph.windowsHelloForBusinessAuthenticationMethod"
   }
  },
  "microsoft.graph.authenticationMethod": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "id": null
   }
  },
  "microsoft.graph.authenticationMethodKeyStrength": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.authenticationMethodPlatform": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.authenticationMethodSignInState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.authenticationPhoneType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.authorizationInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "certificateUserIds": null
   }
  },
  "microsoft.graph.automaticRepliesSetting": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "externalAudience": "microsoft.graph.externalAudienceScope",
    "externalReplyMessage": null,
    "internalReplyMessage": null,
    "scheduledEndDateTime": "microsoft.graph.dateTimeTimeZone",
    "scheduledStartDateTime": "microsoft.graph.dateTimeTimeZone",
    "status": "microsoft.graph.automaticRepliesStatus"
   }
  },
  "microsoft.graph.automaticRepliesStatus": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.baseItem": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdBy": "microsoft.graph.identitySet",
    "createdByUser": "microsoft.graph.user",
    "createdDateTime": null,
    "description": null,
    "eTag": null,
    "id": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedByUser": "microsoft.graph.user",
    "lastModifiedDateTime": null,
    "name": null,
    "parentReference": "microsoft.graph.itemReference",
    "webUrl": null
   }
  },
  "microsoft.graph.baseSitePage": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdBy": "microsoft.graph.identitySet",
    "createdByUser": "microsoft.graph.user",
    "createdDateTime": null,
    "description": null,
    "eTag": null,
    "id": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedByUser": "microsoft.graph.user",
    "lastModifiedDateTime": null,
    "name": null,
    "pageLayout": "microsoft.graph.pageLayoutType",
    "parentReference": "microsoft.graph.itemReference",
    "publishingState": "microsoft.graph.publicationFacet",
    "title": null,
    "webUrl": null
   }
  },
  "microsoft.graph.bodyType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.booleanColumn": {
   "open": false,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.broadcastMeetingAudience": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.broadcastMeetingCaptionSettings": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "isCaptionEnabled": null,
    "spokenLanguage": null,
    "translationLanguages": null
   }
  },
  "microsoft.graph.broadcastMeetingSettings": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowedAudience": "microsoft.graph.broadcastMeetingAudience",
    "captions": "microsoft.graph.broadcastMeetingCaptionSettings",
    "isAttendeeReportEnabled": null,
    "isQuestionAndAnswerEnabled": null,
    "isRecordingEnabled": null,
    "isVideoOnDemandEnabled": null
   }
  },
  "microsoft.graph.bucketAggregationDefinition": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "isDescending": null,
    "minimumCount": null,
    "prefixFilter": null,
    "ranges": "microsoft.graph.bucketAggregationRange",
    "sortBy": "microsoft.graph.bucketAggregationSortProperty"
   }
  },
  "microsoft.graph.bucketAggregationRange": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "from": null,
    "to": null
   }
  },
  "microsoft.graph.bucketAggregationSortProperty": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.bundle": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "album": "microsoft.graph.album",
    "childCount": null
   }
  },
  "microsoft.graph.calculatedColumn": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "format": null,
    "formula": null,
    "outputType": null
   }
  },
  "microsoft.graph.calendar": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowedOnlineMeetingProviders": "microsoft.graph.onlineMeetingProviderType",
    "calendarPermissions": "microsoft.graph.calendarPermission",
    "calendarView": "microsoft.graph.event",
    "canEdit": null,
    "canShare": null,
    "canViewPrivateItems": null,
    "changeKey": null,
    "color": "microsoft.graph.calendarColor",
    "defaultOnlineMeetingProvider": "microsoft.graph.onlineMeetingProviderType",
    "events": "microsoft.graph.event",
    "hexColor": null,
    "id": null,
    "isDefaultCalendar": null,
    "isRemovable": null,
    "isSharedWithMe": null,
    "isTallyingResponses": null,
    "multiValueExtendedProperties": "microsoft.graph.multiValueLegacyExtendedProperty",
    "name": null,
    "owner": "microsoft.graph.emailAddress",
    "singleValueExtendedProperties": "microsoft.graph.singleValueLegacyExtendedProperty"
   }
  },
  "microsoft.graph.calendarColor": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.calendarGroup": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "calendars": "microsoft.graph.calendar",
    "changeKey": null,
    "classId": null,
    "id": null,
    "name": null
   }
  },
  "microsoft.graph.calendarPermission": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowedRoles": "microsoft.graph.calendarRoleType",
    "emailAddress": "microsoft.graph.emailAddress",
    "id": null,
    "isInsideOrganization": null,
    "isRemovable": null,
    "role": "microsoft.graph.calendarRoleType"
   }
  },
  "microsoft.graph.calendarRoleType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.callRecording": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "callId": null,
    "content": null,
    "contentCorrelationId": null,
    "createdDateTime": null,
    "endDateTime": null,
    "id": null,
    "meetingId": null,
    "meetingOrganizer": "microsoft.graph.identitySet",
    "recordingContentUrl": null
   }
  },
  "microsoft.graph.callTranscript": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "callId": null,
    "content": null,
    "contentCorrelationId": null,
    "createdDateTime": null,
    "endDateTime": null,
    "id": null,
    "meetingId": null,
    "meetingOrganizer": "microsoft.graph.identitySet",
    "metadataContent": null,
    "transcriptContentUrl": null
   }
  },
  "microsoft.graph.categoryColor": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.channel": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allMembers": "microsoft.graph.conversationMember",
    "createdDateTime": null,
    "description": null,
    "displayName": null,
    "email": null,
    "enabledApps": "microsoft.graph.teamsApp",
    "filesFolder": "microsoft.graph.driveItem",
    "id": null,
    "isArchived": null,
    "isFavoriteByDefault": null,
    "layoutType": "microsoft.graph.channelLayoutType",
    "members": "microsoft.graph.conversationMember",
    "membershipType": "microsoft.graph.channelMembershipType",
    "messages": "microsoft.graph.chatMessage",
    "migrationMode": "microsoft.graph.migrationMode",
    "originalCreatedDateTime": null,
    "sharedWithTeams": "microsoft.graph.sharedWithChannelTeamInfo",
    "summary": "microsoft.graph.channelSummary",
    "tabs": "microsoft.graph.teamsTab",
    "tenantId": null,
    "webUrl": null
   }
  },
  "microsoft.graph.channelIdentity": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "channelId": null,
    "teamId": null
   }
  },
  "microsoft.graph.channelLayoutType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.channelMembershipType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.channelSummary": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "guestsCount": null,
    "hasMembersFromOtherTenants": null,
    "membersCount": null,
    "ownersCount": null
   }
  },
  "microsoft.graph.chat": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "chatType": "microsoft.graph.chatType",
    "createdDateTime": null,
    "id": null,
    "installedApps": "microsoft.graph.teamsAppInstallation",
    "isHiddenForAllMembers": null,
    "lastMessagePreview": "microsoft.graph.chatMessageInfo",
    "lastUpdatedDateTime": null,
    "members": "microsoft.graph.conversationMember",
    "messages": "microsoft.graph.chatMessage",
    "migrationMode": "microsoft.graph.migrationMode",
    "onlineMeetingInfo": "microsoft.graph.teamworkOnlineMeetingInfo",
    "originalCreatedDateTime": null,
    "permissionGrants": "microsoft.graph.resourceSpecificPermissionGrant",
    "pinnedMessages": "microsoft.graph.pinnedChatMessageInfo",
    "tabs": "microsoft.graph.teamsTab",
    "targetedMessages": "microsoft.graph.targetedChatMessage",
    "tenantId": null,
    "topic": null,
    "viewpoint": "microsoft.graph.chatViewpoint",
    "webUrl": null
   }
  },
  "microsoft.graph.chatInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "messageId": null,
    "replyChainMessageId": null,
    "threadId": null
   }
  },
  "microsoft.graph.chatMessage": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "attachments": "microsoft.graph.chatMessageAttachment",
    "body": "microsoft.graph.itemBody",
    "channelIdentity": "microsoft.graph.channelIdentity",
    "chatId": null,
    "createdDateTime": null,
    "deletedDateTime": null,
    "etag": null,
    "eventDetail": "microsoft.graph.eventMessageDetail",
    "from": "microsoft.graph.chatMessageFromIdentitySet",
    "hostedContents": "microsoft.graph.chatMessageHostedContent",
    "id": null,
    "importance": "microsoft.graph.chatMessageImportance",
    "lastEditedDateTime": null,
    "lastModifiedDateTime": null,
    "locale": null,
    "mentions": "microsoft.graph.chatMessageMention",
    "messageHistory": "microsoft.graph.chatMessageHistoryItem",
    "messageType": "microsoft.graph.chatMessageType",
    "policyViolation": "microsoft.graph.chatMessagePolicyViolation",
    "reactions": "microsoft.graph.chatMessageReaction",
    "replies": "microsoft.graph.chatMessage",
    "replyToId": null,
    "subject": null,
    "summary": null,
    "webUrl": null
   }
  },
  "microsoft.graph.chatMessageActions": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.chatMessageAttachment": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "content": null,
    "contentType": null,
    "contentUrl": null,
    "id": null,
    "name": null,
    "teamsAppId": null,
    "thumbnailUrl": null
   }
  },
  "microsoft.graph.chatMessageFromIdentitySet": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "application": "microsoft.graph.identity",
    "device": "microsoft.graph.identity",
    "user": "microsoft.graph.identity"
   }
  },
  "microsoft.graph.chatMessageHistoryItem": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "actions": "microsoft.graph.chatMessageActions",
    "modifiedDateTime": null,
    "reaction": "microsoft.graph.chatMessageReaction"
   }
  },
  "microsoft.graph.chatMessageHostedContent": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "contentBytes": null,
    "contentType": null,
    "id": null
   }
  },
  "microsoft.graph.chatMessageImportance": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.chatMessageInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "body": "microsoft.graph.itemBody",
    "createdDateTime": null,
    "eventDetail": "microsoft.graph.eventMessageDetail",
    "from": "microsoft.graph.chatMessageFromIdentitySet",
    "id": null,
    "isDeleted": null,
    "messageType": "microsoft.graph.chatMessageType"
   }
  },
  "microsoft.graph.chatMessageMention": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "mentionText": null,
    "mentioned": "microsoft.graph.chatMessageMentionedIdentitySet"
   }
  },
  "microsoft.graph.chatMessageMentionedIdentitySet": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "application": "microsoft.graph.identity",
    "conversation": "microsoft.graph.teamworkConversationIdentity",
    "device": "microsoft.graph.identity",
    "user": "microsoft.graph.identity"
   }
  },
  "microsoft.graph.chatMessagePolicyViolation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "dlpAction": "microsoft.graph.chatMessagePolicyViolationDlpActionTypes",
    "justificationText": null,
    "policyTip": "microsoft.graph.chatMessagePolicyViolationPolicyTip",
    "userAction": "microsoft.graph.chatMessagePolicyViolationUserActionTypes",
    "verdictDetails": "microsoft.graph.chatMessagePolicyViolationVerdictDetailsTypes"
   }
  },
  "microsoft.graph.chatMessagePolicyViolationDlpActionTypes": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.chatMessagePolicyViolationPolicyTip": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "complianceUrl": null,
    "generalText": null,
    "matchedConditionDescriptions": null
   }
  },
  "microsoft.graph.chatMessagePolicyViolationUserActionTypes": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.chatMessagePolicyViolationVerdictDetailsTypes": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.chatMessageReaction": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "displayName": null,
    "reactionContentUrl": null,
    "reactionType": null,
    "user": "microsoft.graph.chatMessageReactionIdentitySet"
   }
  },
  "microsoft.graph.chatMessageReactionIdentitySet": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "application": "microsoft.graph.identity",
    "device": "microsoft.graph.identity",
    "user": "microsoft.graph.identity"
   }
  },
  "microsoft.graph.chatMessageType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.chatRestrictions": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowTextOnly": null
   }
  },
  "microsoft.graph.chatType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.chatViewpoint": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "isHidden": null,
    "lastMessageReadDateTime": null
   }
  },
  "microsoft.graph.checklistItem": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "checkedDateTime": null,
    "createdDateTime": null,
    "displayName": null,
    "id": null,
    "isChecked": null
   }
  },
  "microsoft.graph.choiceColumn": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowTextEntry": null,
    "choices": null,
    "displayAs": null
   }
  },
  "microsoft.graph.cloudClipboardItem": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "expirationDateTime": null,
    "id": null,
    "lastModifiedDateTime": null,
    "payloads": "microsoft.graph.cloudClipboardItemPayload"
   }
  },
  "microsoft.graph.cloudClipboardItemPayload": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "content": null,
    "formatName": null
   }
  },
  "microsoft.graph.cloudClipboardRoot": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "items": "microsoft.graph.cloudClipboardItem"
   }
  },
  "microsoft.graph.cloudPC": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "aadDeviceId": null,
    "displayName": null,
    "gracePeriodEndDateTime": null,
    "id": null,
    "imageDisplayName": null,
    "lastModifiedDateTime": null,
    "managedDeviceId": null,
    "managedDeviceName": null,
    "onPremisesConnectionName": null,
    "provisioningPolicyId": null,
    "provisioningPolicyName": null,
    "provisioningType": "microsoft.graph.cloudPcProvisioningType",
    "servicePlanId": null,
    "servicePlanName": null,
    "userPrincipalName": null
   }
  },
  "microsoft.graph.cloudPcProvisioningType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.cloudVideoInteropInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "moreInfoWebUrl": null,
    "tenantKey": null,
    "videoTeleconferenceId": null
   }
  },
  "microsoft.graph.collapseProperty": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "fields": null,
    "limit": null
   }
  },
  "microsoft.graph.columnDefinition": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "boolean": "microsoft.graph.booleanColumn",
    "calculated": "microsoft.graph.calculatedColumn",
    "choice": "microsoft.graph.choiceColumn",
    "columnGroup": null,
    "contentApprovalStatus": "microsoft.graph.contentApprovalStatusColumn",
    "currency": "microsoft.graph.currencyColumn",
    "dateTime": "microsoft.graph.dateTimeColumn",
    "defaultValue": "microsoft.graph.defaultColumnValue",
    "description": null,
    "displayName": null,
    "enforceUniqueValues": null,
    "geolocation": "microsoft.graph.geolocationColumn",
    "hidden": null,
    "hyperlinkOrPicture": "microsoft.graph.hyperlinkOrPictureColumn",
    "id": null,
    "indexed": null,
    "isDeletable": null,
    "isReorderable": null,
    "isSealed": null,
    "lookup": "microsoft.graph.lookupColumn",
    "name": null,
    "number": "microsoft.graph.numberColumn",
    "personOrGroup": "microsoft.graph.personOrGroupColumn",
    "propagateChanges": null,
    "readOnly": null,
    "required": null,
    "sourceColumn": "microsoft.graph.columnDefinition",
    "sourceContentType": "microsoft.graph.contentTypeInfo",
    "term": "microsoft.graph.termColumn",
    "text": "microsoft.graph.textColumn",
    "thumbnail": "microsoft.graph.thumbnailColumn",
    "type": "microsoft.graph.columnTypes",
    "validation": "microsoft.graph.columnValidation"
   }
  },
  "microsoft.graph.columnLink": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "name": null
   }
  },
  "microsoft.graph.columnTypes": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.columnValidation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "defaultLanguage": null,
    "descriptions": "microsoft.graph.displayNameLocalization",
    "formula": null
   }
  },
  "microsoft.graph.complianceState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.complianceStatus": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.configurationManagerClientEnabledFeatures": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "compliancePolicy": null,
    "deviceConfiguration": null,
    "inventory": null,
    "modernApps": null,
    "resourceAccess": null,
    "windowsUpdateForBusiness": null
   }
  },
  "microsoft.graph.confirmedBy": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.contact": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "assistantName": null,
    "birthday": null,
    "businessAddress": "microsoft.graph.physicalAddress",
    "businessHomePage": null,
    "businessPhones": null,
    "categories": null,
    "changeKey": null,
    "children": null,
    "companyName": null,
    "createdDateTime": null,
    "department": null,
    "displayName": null,
    "emailAddresses": "microsoft.graph.emailAddress",
    "extensions": "microsoft.graph.extension",
    "fileAs": null,
    "generation": null,
    "givenName": null,
    "homeAddress": "microsoft.graph.physicalAddress",
    "homePhones": null,
    "id": null,
    "imAddresses": null,
    "initials": null,
    "jobTitle": null,
    "lastModifiedDateTime": null,
    "manager": null,
    "middleName": null,
    "mobilePhone": null,
    "multiValueExtendedProperties": "microsoft.graph.multiValueLegacyExtendedProperty",
    "nickName": null,
    "officeLocation": null,
    "otherAddress": "microsoft.graph.physicalAddress",
    "parentFolderId": null,
    "personalNotes": null,
    "photo": "microsoft.graph.profilePhoto",
    "primaryEmailAddress": "microsoft.graph.emailAddress",
    "profession": null,
    "secondaryEmailAddress": "microsoft.graph.emailAddress",
    "singleValueExtendedProperties": "microsoft.graph.singleValueLegacyExtendedProperty",
    "spouseName": null,
    "surname": null,
    "tertiaryEmailAddress": "microsoft.graph.emailAddress",
    "title": null,
    "yomiCompanyName": null,
    "yomiGivenName": null,
    "yomiSurname": null
   }
  },
  "microsoft.graph.contactFolder": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "childFolders": "microsoft.graph.contactFolder",
    "contacts": "microsoft.graph.contact",
    "displayName": null,
    "id": null,
    "multiValueExtendedProperties": "microsoft.graph.multiValueLegacyExtendedProperty",
    "parentFolderId": null,
    "singleValueExtendedProperties": "microsoft.graph.singleValueLegacyExtendedProperty"
   }
  },
  "microsoft.graph.contentActivity": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "contentMetadata": "microsoft.graph.processContentRequest",
    "id": null,
    "scopeIdentifier": null,
    "userId": null
   }
  },
  "microsoft.graph.contentApprovalStatusColumn": {
   "open": false,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.contentBase": {
   "open": false,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.contentCategory": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.contentType": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "associatedHubsUrls": null,
    "base": "microsoft.graph.contentType",
    "baseTypes": "microsoft.graph.contentType",
    "columnLinks": "microsoft.graph.columnLink",
    "columnPositions": "microsoft.graph.columnDefinition",
    "columns": "microsoft.graph.columnDefinition",
    "description": null,
    "documentSet": "microsoft.graph.documentSet",
    "documentTemplate": "microsoft.graph.documentSetContent",
    "group": null,
    "hidden": null,
    "id": null,
    "inheritedFrom": "microsoft.graph.itemReference",
    "isBuiltIn": null,
    "name": null,
    "order": "microsoft.graph.contentTypeOrder",
    "parentId": null,
    "propagateChanges": null,
    "readOnly": null,
    "sealed": null
   }
  },
  "microsoft.graph.contentTypeInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "name": null
   }
  },
  "microsoft.graph.contentTypeOrder": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "default": null,
    "position": null
   }
  },
  "microsoft.graph.conversation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "hasAttachments": null,
    "id": null,
    "lastDeliveredDateTime": null,
    "preview": null,
    "threads": "microsoft.graph.conversationThread",
    "topic": null,
    "uniqueSenders": null
   }
  },
  "microsoft.graph.conversationMember": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "id": null,
    "roles": null,
    "visibleHistoryStartDateTime": null
   }
  },
  "microsoft.graph.conversationThread": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "ccRecipients": "microsoft.graph.recipient",
    "hasAttachments": null,
    "id": null,
    "isLocked": null,
    "lastDeliveredDateTime": null,
    "posts": "microsoft.graph.post",
    "preview": null,
    "toRecipients": "microsoft.graph.recipient",
    "topic": null,
    "uniqueSenders": null
   }
  },
  "microsoft.graph.courseStatus": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.currencyColumn": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "locale": null
   }
  },
  "microsoft.graph.currentLabel": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "applicationMode": "microsoft.graph.applicationMode",
    "id": null
   }
  },
  "microsoft.graph.customSecurityAttributeValue": {
   "open": false,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.dateTimeColumn": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayAs": null,
    "format": null
   }
  },
  "microsoft.graph.dateTimeTimeZone": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "dateTime": null,
    "timeZone": null
   }
  },
  "microsoft.graph.dayNote": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "dayNoteDate": null,
    "draftDayNote": "microsoft.graph.itemBody",
    "id": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "sharedDayNote": "microsoft.graph.itemBody"
   }
  },
  "microsoft.graph.dayOfWeek": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.defaultColumnValue": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "formula": null,
    "value": null
   }
  },
  "microsoft.graph.delegateMeetingMessageDeliveryOptions": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.deleted": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "state": null
   }
  },
  "microsoft.graph.device": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "accountEnabled": null,
    "alternativeSecurityIds": "microsoft.graph.alternativeSecurityId",
    "approximateLastSignInDateTime": null,
    "complianceExpirationDateTime": null,
    "deletedDateTime": null,
    "deviceCategory": null,
    "deviceId": null,
    "deviceMetadata": null,
    "deviceOwnership": null,
    "deviceVersion": null,
    "displayName": null,
    "enrollmentProfileName": null,
    "enrollmentType": null,
    "extensions": "microsoft.graph.extension",
    "id": null,
    "isCompliant": null,
    "isManaged": null,
    "isManagementRestricted": null,
    "isRooted": null,
    "managementType": null,
    "manufacturer": null,
    "mdmAppId": null,
    "memberOf": "microsoft.graph.directoryObject",
    "model": null,
    "onPremisesLastSyncDateTime": null,
    "onPremisesSecurityIdentifier": null,
    "onPremisesSyncEnabled": null,
    "operatingSystem": null,
    "operatingSystemVersion": null,
    "physicalIds": null,
    "profileType": null,
    "registeredOwners": "microsoft.graph.directoryObject",
    "registeredUsers": "microsoft.graph.directoryObject",
    "registrationDateTime": null,
    "systemLabels": null,
    "transitiveMemberOf": "microsoft.graph.directoryObject",
    "trustType": null
   }
  },
  "microsoft.graph.deviceActionResult": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "actionName": null,
    "actionState": "microsoft.graph.actionState",
    "lastUpdatedDateTime": null,
    "startDateTime": null
   }
  },
  "microsoft.graph.deviceCategory": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "description": null,
    "displayName": null,
    "id": null
   }
  },
  "microsoft.graph.deviceCompliancePolicySettingState": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "currentValue": null,
    "errorCode": null,
    "errorDescription": null,
    "instanceDisplayName": null,
    "setting": null,
    "settingName": null,
    "sources": "microsoft.graph.settingSource",
    "state": "microsoft.graph.complianceStatus",
    "userEmail": null,
    "userId": null,
    "userName": null,
    "userPrincipalName": null
   }
  },
  "microsoft.graph.deviceCompliancePolicyState": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "id": null,
    "platformType": "microsoft.graph.policyPlatformType",
    "settingCount": null,
    "settingStates": "microsoft.graph.deviceCompliancePolicySettingState",
    "state": "microsoft.graph.complianceStatus",
    "version": null
   }
  },
  "microsoft.graph.deviceConfigurationSettingState": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "currentValue": null,
    "errorCode": null,
    "errorDescription": null,
    "instanceDisplayName": null,
    "setting": null,
    "settingName": null,
    "sources": "microsoft.graph.settingSource",
    "state": "microsoft.graph.complianceStatus",
    "userEmail": null,
    "userId": null,
    "userName": null,
    "userPrincipalName": null
   }
  },
  "microsoft.graph.deviceConfigurationState": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "id": null,
    "platformType": "microsoft.graph.policyPlatformType",
    "settingCount": null,
    "settingStates": "microsoft.graph.deviceConfigurationSettingState",
    "state": "microsoft.graph.complianceStatus",
    "version": null
   }
  },
  "microsoft.graph.deviceEnrollmentType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.deviceHealthAttestationState": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "attestationIdentityKey": null,
    "bitLockerStatus": null,
    "bootAppSecurityVersion": null,
    "bootDebugging": null,
    "bootManagerSecurityVersion": null,
    "bootManagerVersion": null,
    "bootRevisionListInfo": null,
    "codeIntegrity": null,
    "codeIntegrityCheckVersion": null,
    "codeIntegrityPolicy": null,
    "contentNamespaceUrl": null,
    "contentVersion": null,
    "dataExcutionPolicy": null,
    "deviceHealthAttestationStatus": null,
    "earlyLaunchAntiMalwareDriverProtection": null,
    "healthAttestationSupportedStatus": null,
    "healthStatusMismatchInfo": null,
    "issuedDateTime": null,
    "lastUpdateDateTime": null,
    "operatingSystemKernelDebugging": null,
    "operatingSystemRevListInfo": null,
    "pcr0": null,
    "pcrHashAlgorithm": null,
    "resetCount": null,
    "restartCount": null,
    "safeMode": null,
    "secureBoot": null,
    "secureBootConfigurationPolicyFingerPrint": null,
    "testSigning": null,
    "tpmVersion": null,
    "virtualSecureMode": null,
    "windowsPE": null
   }
  },
  "microsoft.graph.deviceLogCollectionResponse": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "enrolledByUser": null,
    "expirationDateTimeUTC": null,
    "id": null,
    "initiatedByUserPrincipalName": null,
    "managedDeviceId": null,
    "receivedDateTimeUTC": null,
    "requestedDateTimeUTC": null,
    "sizeInKB": "ReferenceNumeric",
    "status": "microsoft.graph.appLogUploadState"
   }
  },
  "microsoft.graph.deviceManagementExchangeAccessState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.deviceManagementExchangeAccessStateReason": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.deviceManagementTroubleshootingEvent": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "correlationId": null,
    "eventDateTime": null,
    "id": null
   }
  },
  "microsoft.graph.deviceMetadata": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "deviceType": null,
    "ipAddress": null,
    "operatingSystemSpecifications": "microsoft.graph.operatingSystemSpecifications"
   }
  },
  "microsoft.graph.deviceRegistrationState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.directoryObject": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "deletedDateTime": null,
    "id": null
   }
  },
  "microsoft.graph.displayNameLocalization": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "languageTag": null
   }
  },
  "microsoft.graph.documentSet": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowedContentTypes": "microsoft.graph.contentTypeInfo",
    "defaultContents": "microsoft.graph.documentSetContent",
    "propagateWelcomePageChanges": null,
    "sharedColumns": "microsoft.graph.columnDefinition",
    "shouldPrefixNameToFile": null,
    "welcomePageColumns": "microsoft.graph.columnDefinition",
    "welcomePageUrl": null
   }
  },
  "microsoft.graph.documentSetContent": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "contentType": "microsoft.graph.contentTypeInfo",
    "fileName": null,
    "folderName": null
   }
  },
  "microsoft.graph.documentSetVersion": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "comment": null,
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "fields": "microsoft.graph.fieldValueSet",
    "id": null,
    "items": "microsoft.graph.documentSetVersionItem",
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "publication": "microsoft.graph.publicationFacet",
    "shouldCaptureMinorVersion": null
   }
  },
  "microsoft.graph.documentSetVersionItem": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "itemId": null,
    "title": null,
    "versionId": null
   }
  },
  "microsoft.graph.drive": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "bundles": "microsoft.graph.driveItem",
    "createdBy": "microsoft.graph.identitySet",
    "createdByUser": "microsoft.graph.user",
    "createdDateTime": null,
    "description": null,
    "driveType": null,
    "eTag": null,
    "following": "microsoft.graph.driveItem",
    "id": null,
    "items": "microsoft.graph.driveItem",
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedByUser": "microsoft.graph.user",
    "lastModifiedDateTime": null,
    "list": "microsoft.graph.list",
    "name": null,
    "owner": "microsoft.graph.identitySet",
    "parentReference": "microsoft.graph.itemReference",
    "quota": "microsoft.graph.quota",
    "root": "microsoft.graph.driveItem",
    "sharePointIds": "microsoft.graph.sharepointIds",
    "special": "microsoft.graph.driveItem",
    "system": "microsoft.graph.systemFacet",
    "webUrl": null
   }
  },
  "microsoft.graph.driveItem": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "analytics": "microsoft.graph.itemAnalytics",
    "audio": "microsoft.graph.audio",
    "bundle": "microsoft.graph.bundle",
    "cTag": null,
    "children": "microsoft.graph.driveItem",
    "content": null,
    "createdBy": "microsoft.graph.identitySet",
    "createdByUser": "microsoft.graph.user",
    "createdDateTime": null,
    "deleted": "microsoft.graph.deleted",
    "description": null,
    "eTag": null,
    "file": "microsoft.graph.file",
    "fileSystemInfo": "microsoft.graph.fileSystemInfo",
    "folder": "microsoft.graph.folder",
    "id": null,
    "image": "microsoft.graph.image",
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedByUser": "microsoft.graph.user",
    "lastModifiedDateTime": null,
    "listItem": "microsoft.graph.listItem",
    "location": "microsoft.graph.geoCoordinates",
    "malware": "microsoft.graph.malware",
    "name": null,
    "package": "microsoft.graph.package",
    "parentReference": "microsoft.graph.itemReference",
    "pendingOperations": "microsoft.graph.pendingOperations",
    "permissions": "microsoft.graph.permission",
    "photo": "microsoft.graph.photo",
    "publication": "microsoft.graph.publicationFacet",
    "remoteItem": "microsoft.graph.remoteItem",
    "retentionLabel": "microsoft.graph.itemRetentionLabel",
    "root": "microsoft.graph.root",
    "searchResult": "microsoft.graph.searchResult",
    "shared": "microsoft.graph.shared",
    "sharepointIds": "microsoft.graph.sharepointIds",
    "size": null,
    "specialFolder": "microsoft.graph.specialFolder",
    "subscriptions": "microsoft.graph.subscription",
    "thumbnails": "microsoft.graph.thumbnailSet",
    "versions": "microsoft.graph.driveItemVersion",
    "video": "microsoft.graph.video",
    "webDavUrl": null,
    "webUrl": null,
    "workbook": "microsoft.graph.workbook"
   }
  },
  "microsoft.graph.driveItemVersion": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "content": null,
    "id": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "publication": "microsoft.graph.publicationFacet",
    "size": null
   }
  },
  "microsoft.graph.driveRecipient": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "alias": null,
    "email": null,
    "objectId": null
   }
  },
  "microsoft.graph.emailAddress": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "address": null,
    "name": null
   }
  },
  "microsoft.graph.emailAuthenticationMethod": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "emailAddress": null,
    "id": null
   }
  },
  "microsoft.graph.employeeExperienceUser": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "assignedRoles": "microsoft.graph.engagementRole",
    "id": null,
    "learningCourseActivities": "microsoft.graph.learningCourseActivity"
   }
  },
  "microsoft.graph.employeeOrgData": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "costCenter": null,
    "division": null
   }
  },
  "microsoft.graph.engagementRole": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "id": null,
    "members": "microsoft.graph.engagementRoleMember"
   }
  },
  "microsoft.graph.engagementRoleMember": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "id": null,
    "user": "microsoft.graph.user",
    "userId": null
   }
  },
  "microsoft.graph.entity": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null
   }
  },
  "microsoft.graph.entityType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.event": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowNewTimeProposals": null,
    "attachments": "microsoft.graph.attachment",
    "attendees": "microsoft.graph.attendee",
    "body": "microsoft.graph.itemBody",
    "bodyPreview": null,
    "calendar": "microsoft.graph.calendar",
    "cancelledOccurrences": null,
    "categories": null,
    "changeKey": null,
    "createdDateTime": null,
    "end": "microsoft.graph.dateTimeTimeZone",
    "exceptionOccurrences": "microsoft.graph.event",
    "extensions": "microsoft.graph.extension",
    "hasAttachments": null,
    "hideAttendees": null,
    "iCalUId": null,
    "id": null,
    "importance": "microsoft.graph.importance",
    "instances": "microsoft.graph.event",
    "isAllDay": null,
    "isCancelled": null,
    "isDraft": null,
    "isOnlineMeeting": null,
    "isOrganizer": null,
    "isReminderOn": null,
    "lastModifiedDateTime": null,
    "location": "microsoft.graph.location",
    "locations": "microsoft.graph.location",
    "multiValueExtendedProperties": "microsoft.graph.multiValueLegacyExtendedProperty",
    "onlineMeeting": "microsoft.graph.onlineMeetingInfo",
    "onlineMeetingProvider": "microsoft.graph.onlineMeetingProviderType",
    "onlineMeetingUrl": null,
    "organizer": "microsoft.graph.recipient",
    "originalEndTimeZone": null,
    "originalStart": null,
    "originalStartTimeZone": null,
    "recurrence": "microsoft.graph.patternedRecurrence",
    "reminderMinutesBeforeStart": null,
    "responseRequested": null,
    "responseStatus": "microsoft.graph.responseStatus",
    "sensitivity": "microsoft.graph.sensitivity",
    "seriesMasterId": null,
    "showAs": "microsoft.graph.freeBusyStatus",
    "singleValueExtendedProperties": "microsoft.graph.singleValueLegacyExtendedProperty",
    "start": "microsoft.graph.dateTimeTimeZone",
    "subject": null,
    "transactionId": null,
    "type": "microsoft.graph.eventType",
    "webLink": null
   }
  },
  "microsoft.graph.eventMessageDetail": {
   "open": false,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.eventType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.exchangeSettings": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "primaryMailboxId": null
   }
  },
  "microsoft.graph.extension": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null
   }
  },
  "microsoft.graph.externalAudienceScope": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.externalAuthenticationMethod": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "configurationId": null,
    "createdDateTime": null,
    "displayName": null,
    "id": null
   }
  },
  "microsoft.graph.externalLink": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "href": null
   }
  },
  "microsoft.graph.fido2AuthenticationMethod": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "aaGuid": null,
    "attestationCertificates": null,
    "attestationLevel": "microsoft.graph.attestationLevel",
    "createdDateTime": null,
    "displayName": null,
    "id": null,
    "model": null,
    "passkeyType": "microsoft.graph.passkeyType",
    "publicKeyCredential": "microsoft.graph.webauthnPublicKeyCredential"
   }
  },
  "microsoft.graph.fieldValueSet": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null
   }
  },
  "microsoft.graph.file": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "hashes": "microsoft.graph.hashes",
    "mimeType": null,
    "processingMetadata": null
   }
  },
  "microsoft.graph.fileAttachment": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "contentBytes": null,
    "contentId": null,
    "contentLocation": null,
    "contentType": null,
    "id": null,
    "isInline": null,
    "lastModifiedDateTime": null,
    "name": null,
    "size": null
   }
  },
  "microsoft.graph.fileSystemInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "lastAccessedDateTime": null,
    "lastModifiedDateTime": null
   }
  },
  "microsoft.graph.folder": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "childCount": null,
    "view": "microsoft.graph.folderView"
   }
  },
  "microsoft.graph.folderView": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "sortBy": null,
    "sortOrder": null,
    "viewType": null
   }
  },
  "microsoft.graph.followupFlag": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "completedDateTime": "microsoft.graph.dateTimeTimeZone",
    "dueDateTime": "microsoft.graph.dateTimeTimeZone",
    "flagStatus": "microsoft.graph.followupFlagStatus",
    "startDateTime": "microsoft.graph.dateTimeTimeZone"
   }
  },
  "microsoft.graph.followupFlagStatus": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.freeBusyStatus": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.geoCoordinates": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "altitude": "ReferenceNumeric",
    "latitude": "ReferenceNumeric",
    "longitude": "ReferenceNumeric"
   }
  },
  "microsoft.graph.geolocationColumn": {
   "open": false,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.giphyRatingType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.group": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "acceptedSenders": "microsoft.graph.directoryObject",
    "accessType": "microsoft.graph.groupAccessType",
    "allowExternalSenders": null,
    "appRoleAssignments": "microsoft.graph.appRoleAssignment",
    "assignedLabels": "microsoft.graph.assignedLabel",
    "assignedLicenses": "microsoft.graph.assignedLicense",
    "autoSubscribeNewMembers": null,
    "calendar": "microsoft.graph.calendar",
    "calendarView": "microsoft.graph.event",
    "classification": null,
    "conversations": "microsoft.graph.conversation",
    "createdDateTime": null,
    "createdOnBehalfOf": "microsoft.graph.directoryObject",
    "deletedDateTime": null,
    "description": null,
    "displayName": null,
    "drive": "microsoft.graph.drive",
    "drives": "microsoft.graph.drive",
    "events": "microsoft.graph.event",
    "expirationDateTime": null,
    "extensions": "microsoft.graph.extension",
    "groupLifecyclePolicies": "microsoft.graph.groupLifecyclePolicy",
    "groupTypes": null,
    "hasMembersWithLicenseErrors": null,
    "hideFromAddressLists": null,
    "hideFromOutlookClients": null,
    "id": null,
    "infoCatalogs": null,
    "isArchived": null,
    "isAssignableToRole": null,
    "isFavorite": null,
    "isManagementRestricted": null,
    "isSubscribedByMail": null,
    "licenseProcessingState": "microsoft.graph.licenseProcessingState",
    "mail": null,
    "mailEnabled": null,
    "mailNickname": null,
    "memberOf": "microsoft.graph.directoryObject",
    "members": "microsoft.graph.directoryObject",
    "membersWithLicenseErrors": "microsoft.graph.directoryObject",
    "membershipRule": null,
    "membershipRuleProcessingState": null,
    "onPremisesDomainName": null,
    "onPremisesExtensionAttributes": "microsoft.graph.onPremisesExtensionAttributes",
    "onPremisesLastSyncDateTime": null,
    "onPremisesNetBiosName": null,
    "onPremisesProvisioningErrors": "microsoft.graph.onPremisesProvisioningError",
    "onPremisesSamAccountName": null,
    "onPremisesSecurityIdentifier": null,
    "onPremisesSyncBehavior": "microsoft.graph.onPremisesSyncBehavior",
    "onPremisesSyncEnabled": null,
    "onenote": "microsoft.graph.onenote",
    "organizationId": null,
    "owners": "microsoft.graph.directoryObject",
    "permissionGrants": "microsoft.graph.resourceSpecificPermissionGrant",
    "photo": "microsoft.graph.profilePhoto",
    "photos": "microsoft.graph.profilePhoto",
    "planner": "microsoft.graph.plannerGroup",
    "preferredDataLocation": null,
    "preferredLanguage": null,
    "proxyAddresses": null,
    "rejectedSenders": "microsoft.graph.directoryObject",
    "renewedDateTime": null,
    "resourceBehaviorOptions": null,
    "resourceProvisioningOptions": null,
    "securityEnabled": null,
    "securityIdentifier": null,
    "serviceProvisioningErrors": "microsoft.graph.serviceProvisioningError",
    "settings": "microsoft.graph.groupSetting",
    "sites": "microsoft.graph.site",
    "team": "microsoft.graph.team",
    "theme": null,
    "threads": "microsoft.graph.conversationThread",
    "transitiveMemberOf": "microsoft.graph.directoryObject",
    "transitiveMembers": "microsoft.graph.directoryObject",
    "uniqueName": null,
    "unseenConversationsCount": null,
    "unseenCount": null,
    "unseenMessagesCount": null,
    "visibility": null,
    "welcomeMessageEnabled": null
   }
  },
  "microsoft.graph.groupAccessType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.groupLifecyclePolicy": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "alternateNotificationEmails": null,
    "groupLifetimeInDays": null,
    "id": null,
    "managedGroupTypes": null
   }
  },
  "microsoft.graph.groupSetting": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "id": null,
    "templateId": null,
    "values": "microsoft.graph.settingValue"
   }
  },
  "microsoft.graph.hashes": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "crc32Hash": null,
    "quickXorHash": null,
    "sha1Hash": null,
    "sha256Hash": null
   }
  },
  "microsoft.graph.hyperlinkOrPictureColumn": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "isPicture": null
   }
  },
  "microsoft.graph.identity": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "id": null
   }
  },
  "microsoft.graph.identitySet": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "application": "microsoft.graph.identity",
    "device": "microsoft.graph.identity",
    "user": "microsoft.graph.identity"
   }
  },
  "microsoft.graph.image": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "height": null,
    "width": null
   }
  },
  "microsoft.graph.imageInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "addImageQuery": null,
    "alternateText": null,
    "alternativeText": null,
    "iconUrl": null
   }
  },
  "microsoft.graph.importance": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.incompleteData": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "missingDataBeforeDateTime": null,
    "wasThrottled": null
   }
  },
  "microsoft.graph.inferenceClassification": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "overrides": "microsoft.graph.inferenceClassificationOverride"
   }
  },
  "microsoft.graph.inferenceClassificationOverride": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "classifyAs": "microsoft.graph.inferenceClassificationType",
    "id": null,
    "senderEmailAddress": "microsoft.graph.emailAddress"
   }
  },
  "microsoft.graph.inferenceClassificationType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.insightIdentity": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "address": null,
    "displayName": null,
    "id": null
   }
  },
  "microsoft.graph.integerRange": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "end": null,
    "start": null
   }
  },
  "microsoft.graph.integratedApplicationMetadata": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "name": null,
    "version": null
   }
  },
  "microsoft.graph.internetMessageHeader": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "name": null,
    "value": null
   }
  },
  "microsoft.graph.itemActionStat": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "actionCount": null,
    "actorCount": null
   }
  },
  "microsoft.graph.itemActivity": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "access": "microsoft.graph.accessAction",
    "activityDateTime": null,
    "actor": "microsoft.graph.identitySet",
    "driveItem": "microsoft.graph.driveItem",
    "id": null
   }
  },
  "microsoft.graph.itemActivityStat": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "access": "microsoft.graph.itemActionStat",
    "activities": "microsoft.graph.itemActivity",
    "create": "microsoft.graph.itemActionStat",
    "delete": "microsoft.graph.itemActionStat",
    "edit": "microsoft.graph.itemActionStat",
    "endDateTime": null,
    "id": null,
    "incompleteData": "microsoft.graph.incompleteData",
    "isTrending": null,
    "move": "microsoft.graph.itemActionStat",
    "startDateTime": null
   }
  },
  "microsoft.graph.itemAnalytics": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allTime": "microsoft.graph.itemActivityStat",
    "id": null,
    "itemActivityStats": "microsoft.graph.itemActivityStat",
    "lastSevenDays": "microsoft.graph.itemActivityStat"
   }
  },
  "microsoft.graph.itemBody": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "content": null,
    "contentType": "microsoft.graph.bodyType"
   }
  },
  "microsoft.graph.itemInsights": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "shared": "microsoft.graph.sharedInsight",
    "trending": "microsoft.graph.trending",
    "used": "microsoft.graph.usedInsight"
   }
  },
  "microsoft.graph.itemReference": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "driveId": null,
    "driveType": null,
    "id": null,
    "name": null,
    "path": null,
    "shareId": null,
    "sharepointIds": "microsoft.graph.sharepointIds",
    "siteId": null
   }
  },
  "microsoft.graph.itemRetentionLabel": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "isLabelAppliedExplicitly": null,
    "labelAppliedBy": "microsoft.graph.identitySet",
    "labelAppliedDateTime": null,
    "name": null,
    "retentionSettings": "microsoft.graph.retentionLabelSettings"
   }
  },
  "microsoft.graph.joinMeetingIdSettings": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "isPasscodeRequired": null,
    "joinMeetingId": null,
    "passcode": null
   }
  },
  "microsoft.graph.keyValue": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "key": null,
    "value": null
   }
  },
  "microsoft.graph.labelActionSource": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.learningCourseActivity": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "completedDateTime": null,
    "completionPercentage": null,
    "externalcourseActivityId": null,
    "id": null,
    "learnerUserId": null,
    "learningContentId": null,
    "learningProviderId": null,
    "status": "microsoft.graph.courseStatus"
   }
  },
  "microsoft.graph.licenseAssignmentState": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "assignedByGroup": null,
    "disabledPlans": null,
    "error": null,
    "lastUpdatedDateTime": null,
    "skuId": null,
    "state": null
   }
  },
  "microsoft.graph.licenseDetails": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "servicePlans": "microsoft.graph.servicePlanInfo",
    "skuId": null,
    "skuPartNumber": null
   }
  },
  "microsoft.graph.licenseProcessingState": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "state": null
   }
  },
  "microsoft.graph.linkedResource": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "applicationName": null,
    "displayName": null,
    "externalId": null,
    "id": null,
    "webUrl": null
   }
  },
  "microsoft.graph.list": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "columns": "microsoft.graph.columnDefinition",
    "contentTypes": "microsoft.graph.contentType",
    "createdBy": "microsoft.graph.identitySet",
    "createdByUser": "microsoft.graph.user",
    "createdDateTime": null,
    "description": null,
    "displayName": null,
    "drive": "microsoft.graph.drive",
    "eTag": null,
    "id": null,
    "items": "microsoft.graph.listItem",
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedByUser": "microsoft.graph.user",
    "lastModifiedDateTime": null,
    "list": "microsoft.graph.listInfo",
    "name": null,
    "operations": "microsoft.graph.richLongRunningOperation",
    "parentReference": "microsoft.graph.itemReference",
    "permissions": "microsoft.graph.permission",
    "sharepointIds": "microsoft.graph.sharepointIds",
    "subscriptions": "microsoft.graph.subscription",
    "system": "microsoft.graph.systemFacet",
    "webUrl": null
   }
  },
  "microsoft.graph.listInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "contentTypesEnabled": null,
    "hidden": null,
    "template": null
   }
  },
  "microsoft.graph.listItem": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "analytics": "microsoft.graph.itemAnalytics",
    "contentType": "microsoft.graph.contentTypeInfo",
    "createdBy": "microsoft.graph.identitySet",
    "createdByUser": "microsoft.graph.user",
    "createdDateTime": null,
    "deleted": "microsoft.graph.deleted",
    "description": null,
    "documentSetVersions": "microsoft.graph.documentSetVersion",
    "driveItem": "microsoft.graph.driveItem",
    "eTag": null,
    "fields": "microsoft.graph.fieldValueSet",
    "id": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedByUser": "microsoft.graph.user",
    "lastModifiedDateTime": null,
    "name": null,
    "parentReference": "microsoft.graph.itemReference",
    "permissions": "microsoft.graph.permission",
    "sharepointIds": "microsoft.graph.sharepointIds",
    "versions": "microsoft.graph.listItemVersion",
    "webUrl": null
   }
  },
  "microsoft.graph.listItemVersion": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "fields": "microsoft.graph.fieldValueSet",
    "id": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "publication": "microsoft.graph.publicationFacet"
   }
  },
  "microsoft.graph.lobbyBypassScope": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.lobbyBypassSettings": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "isDialInBypassEnabled": null,
    "scope": "microsoft.graph.lobbyBypassScope"
   }
  },
  "microsoft.graph.localeInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "locale": null
   }
  },
  "microsoft.graph.location": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "address": "microsoft.graph.physicalAddress",
    "coordinates": "microsoft.graph.outlookGeoCoordinates",
    "displayName": null,
    "locationEmailAddress": null,
    "locationType": "microsoft.graph.locationType",
    "locationUri": null,
    "uniqueId": null,
    "uniqueIdType": "microsoft.graph.locationUniqueIdType"
   }
  },
  "microsoft.graph.locationType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.locationUniqueIdType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.longRunningOperation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "id": null,
    "lastActionDateTime": null,
    "resourceLocation": null,
    "status": "microsoft.graph.longRunningOperationStatus",
    "statusDetail": null
   }
  },
  "microsoft.graph.longRunningOperationStatus": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.lookupColumn": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowMultipleValues": null,
    "allowUnlimitedLength": null,
    "columnName": null,
    "listId": null,
    "primaryLookupColumnId": null
   }
  },
  "microsoft.graph.mailFolder": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "childFolderCount": null,
    "childFolders": "microsoft.graph.mailFolder",
    "displayName": null,
    "id": null,
    "isHidden": null,
    "messageRules": "microsoft.graph.messageRule",
    "messages": "microsoft.graph.message",
    "multiValueExtendedProperties": "microsoft.graph.multiValueLegacyExtendedProperty",
    "parentFolderId": null,
    "singleValueExtendedProperties": "microsoft.graph.singleValueLegacyExtendedProperty",
    "totalItemCount": null,
    "unreadItemCount": null
   }
  },
  "microsoft.graph.mailboxSettings": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "archiveFolder": null,
    "automaticRepliesSetting": "microsoft.graph.automaticRepliesSetting",
    "dateFormat": null,
    "delegateMeetingMessageDeliveryOptions": "microsoft.graph.delegateMeetingMessageDeliveryOptions",
    "language": "microsoft.graph.localeInfo",
    "timeFormat": null,
    "timeZone": null,
    "userPurpose": "microsoft.graph.userPurpose",
    "workingHours": "microsoft.graph.workingHours"
   }
  },
  "microsoft.graph.malware": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "description": null
   }
  },
  "microsoft.graph.managedAppFlaggedReason": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.managedAppOperation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "id": null,
    "lastModifiedDateTime": null,
    "state": null,
    "version": null
   }
  },
  "microsoft.graph.managedAppPolicy": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "description": null,
    "displayName": null,
    "id": null,
    "lastModifiedDateTime": null,
    "version": null
   }
  },
  "microsoft.graph.managedAppRegistration": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "appIdentifier": "microsoft.graph.mobileAppIdentifier",
    "applicationVersion": null,
    "appliedPolicies": "microsoft.graph.managedAppPolicy",
    "createdDateTime": null,
    "deviceName": null,
    "deviceTag": null,
    "deviceType": null,
    "flaggedReasons": "microsoft.graph.managedAppFlaggedReason",
    "id": null,
    "intendedPolicies": "microsoft.graph.managedAppPolicy",
    "lastSyncDateTime": null,
    "managementSdkVersion": null,
    "operations": "microsoft.graph.managedAppOperation",
    "platformVersion": null,
    "userId": null,
    "version": null
   }
  },
  "microsoft.graph.managedDevice": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "activationLockBypassCode": null,
    "androidSecurityPatchLevel": null,
    "azureADDeviceId": null,
    "azureADRegistered": null,
    "complianceGracePeriodExpirationDateTime": null,
    "complianceState": "microsoft.graph.complianceState",
    "configurationManagerClientEnabledFeatures": "microsoft.graph.configurationManagerClientEnabledFeatures",
    "deviceActionResults": "microsoft.graph.deviceActionResult",
    "deviceCategory": "microsoft.graph.deviceCategory",
    "deviceCategoryDisplayName": null,
    "deviceCompliancePolicyStates": "microsoft.graph.deviceCompliancePolicyState",
    "deviceConfigurationStates": "microsoft.graph.deviceConfigurationState",
    "deviceEnrollmentType": "microsoft.graph.deviceEnrollmentType",
    "deviceHealthAttestationState": "microsoft.graph.deviceHealthAttestationState",
    "deviceName": null,
    "deviceRegistrationState": "microsoft.graph.deviceRegistrationState",
    "easActivated": null,
    "easActivationDateTime": null,
    "easDeviceId": null,
    "emailAddress": null,
    "enrolledDateTime": null,
    "enrollmentProfileName": null,
    "ethernetMacAddress": null,
    "exchangeAccessState": "microsoft.graph.deviceManagementExchangeAccessState",
    "exchangeAccessStateReason": "microsoft.graph.deviceManagementExchangeAccessStateReason",
    "exchangeLastSuccessfulSyncDateTime": null,
    "freeStorageSpaceInBytes": null,
    "iccid": null,
    "id": null,
    "imei": null,
    "isEncrypted": null,
    "isSupervised": null,
    "jailBroken": null,
    "lastSyncDateTime": null,
    "logCollectionRequests": "microsoft.graph.deviceLogCollectionResponse",
    "managedDeviceName": null,
    "managedDeviceOwnerType": "microsoft.graph.managedDeviceOwnerType",
    "managementAgent": "microsoft.graph.managementAgentType",
    "managementCertificateExpirationDate": null,
    "managementState": "microsoft.graph.managementState",
    "manufacturer": null,
    "meid": null,
    "model": null,
    "notes": null,
    "operatingSystem": null,
    "osVersion": null,
    "partnerReportedThreatState": "microsoft.graph.managedDevicePartnerReportedHealthState",
    "phoneNumber": null,
    "physicalMemoryInBytes": null,
    "remoteAssistanceSessionErrorDetails": null,
    "remoteAssistanceSessionUrl": null,
    "requireUserEnrollmentApproval": null,
    "serialNumber": null,
    "subscriberCarrier": null,
    "totalStorageSpaceInBytes": null,
    "udid": null,
    "userDisplayName": null,
    "userId": null,
    "userPrincipalName": null,
    "users": "microsoft.graph.user",
    "wiFiMacAddress": null,
    "windowsProtectionState": "microsoft.graph.windowsProtectionState"
   }
  },
  "microsoft.graph.managedDeviceOwnerType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.managedDevicePartnerReportedHealthState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.managementAgentType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.managementState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.maxWorkLocationDetails": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.meetingAttendanceReport": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "attendanceRecords": "microsoft.graph.attendanceRecord",
    "externalEventInformation": "microsoft.graph.virtualEventExternalInformation",
    "id": null,
    "meetingEndDateTime": null,
    "meetingStartDateTime": null,
    "totalParticipantCount": null
   }
  },
  "microsoft.graph.meetingChatHistoryDefaultMode": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.meetingChatMode": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.meetingEngagement": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "dateTime": null,
    "engagementSubType": null,
    "engagementType": "microsoft.graph.meetingEngagementType"
   }
  },
  "microsoft.graph.meetingEngagementType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.meetingLiveShareOptions": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.meetingParticipantInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "identity": "microsoft.graph.identitySet",
    "role": "microsoft.graph.onlineMeetingRole",
    "upn": null
   }
  },
  "microsoft.graph.meetingParticipants": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "attendees": "microsoft.graph.meetingParticipantInfo",
    "organizer": "microsoft.graph.meetingParticipantInfo"
   }
  },
  "microsoft.graph.message": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "attachments": "microsoft.graph.attachment",
    "bccRecipients": "microsoft.graph.recipient",
    "body": "microsoft.graph.itemBody",
    "bodyPreview": null,
    "categories": null,
    "ccRecipients": "microsoft.graph.recipient",
    "changeKey": null,
    "conversationId": null,
    "conversationIndex": null,
    "createdDateTime": null,
    "extensions": "microsoft.graph.extension",
    "flag": "microsoft.graph.followupFlag",
    "from": "microsoft.graph.recipient",
    "hasAttachments": null,
    "id": null,
    "importance": "microsoft.graph.importance",
    "inferenceClassification": "microsoft.graph.inferenceClassificationType",
    "internetMessageHeaders": "microsoft.graph.internetMessageHeader",
    "internetMessageId": null,
    "isDeliveryReceiptRequested": null,
    "isDraft": null,
    "isRead": null,
    "isReadReceiptRequested": null,
    "lastModifiedDateTime": null,
    "multiValueExtendedProperties": "microsoft.graph.multiValueLegacyExtendedProperty",
    "parentFolderId": null,
    "receivedDateTime": null,
    "replyTo": "microsoft.graph.recipient",
    "sender": "microsoft.graph.recipient",
    "sentDateTime": null,
    "singleValueExtendedProperties": "microsoft.graph.singleValueLegacyExtendedProperty",
    "subject": null,
    "toRecipients": "microsoft.graph.recipient",
    "uniqueBody": "microsoft.graph.itemBody",
    "webLink": null
   }
  },
  "microsoft.graph.messageActionFlag": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.messageRule": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "actions": "microsoft.graph.messageRuleActions",
    "conditions": "microsoft.graph.messageRulePredicates",
    "displayName": null,
    "exceptions": "microsoft.graph.messageRulePredicates",
    "hasError": null,
    "id": null,
    "isEnabled": null,
    "isReadOnly": null,
    "sequence": null
   }
  },
  "microsoft.graph.messageRuleActions": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "assignCategories": null,
    "copyToFolder": null,
    "delete": null,
    "forwardAsAttachmentTo": "microsoft.graph.recipient",
    "forwardTo": "microsoft.graph.recipient",
    "markAsRead": null,
    "markImportance": "microsoft.graph.importance",
    "moveToFolder": null,
    "permanentDelete": null,
    "redirectTo": "microsoft.graph.recipient",
    "stopProcessingRules": null
   }
  },
  "microsoft.graph.messageRulePredicates": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "bodyContains": null,
    "bodyOrSubjectContains": null,
    "categories": null,
    "fromAddresses": "microsoft.graph.recipient",
    "hasAttachments": null,
    "headerContains": null,
    "importance": "microsoft.graph.importance",
    "isApprovalRequest": null,
    "isAutomaticForward": null,
    "isAutomaticReply": null,
    "isEncrypted": null,
    "isMeetingRequest": null,
    "isMeetingResponse": null,
    "isNonDeliveryReport": null,
    "isPermissionControlled": null,
    "isReadReceipt": null,
    "isSigned": null,
    "isVoicemail": null,
    "messageActionFlag": "microsoft.graph.messageActionFlag",
    "notSentToMe": null,
    "recipientContains": null,
    "senderContains": null,
    "sensitivity": "microsoft.graph.sensitivity",
    "sentCcMe": null,
    "sentOnlyToMe": null,
    "sentToAddresses": "microsoft.graph.recipient",
    "sentToMe": null,
    "sentToOrCcMe": null,
    "subjectContains": null,
    "withinSizeRange": "microsoft.graph.sizeRange"
   }
  },
  "microsoft.graph.microsoftAuthenticatorAuthenticationMethod": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "device": "microsoft.graph.device",
    "deviceTag": null,
    "displayName": null,
    "id": null,
    "phoneAppVersion": null
   }
  },
  "microsoft.graph.migrationMode": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.mobileAppIdentifier": {
   "open": false,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.multiValueLegacyExtendedProperty": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "value": null
   }
  },
  "microsoft.graph.note": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "attachments": "microsoft.graph.attachment",
    "body": "microsoft.graph.itemBody",
    "bodyPreview": null,
    "categories": null,
    "changeKey": null,
    "createdDateTime": null,
    "extensions": "microsoft.graph.extension",
    "hasAttachments": null,
    "id": null,
    "isDeleted": null,
    "lastModifiedDateTime": null,
    "multiValueExtendedProperties": "microsoft.graph.multiValueLegacyExtendedProperty",
    "singleValueExtendedProperties": "microsoft.graph.singleValueLegacyExtendedProperty",
    "subject": null
   }
  },
  "microsoft.graph.notebook": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "displayName": null,
    "id": null,
    "isDefault": null,
    "isShared": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "links": "microsoft.graph.notebookLinks",
    "sectionGroups": "microsoft.graph.sectionGroup",
    "sectionGroupsUrl": null,
    "sections": "microsoft.graph.onenoteSection",
    "sectionsUrl": null,
    "self": null,
    "userRole": "microsoft.graph.onenoteUserRole"
   }
  },
  "microsoft.graph.notebookLinks": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "oneNoteClientUrl": "microsoft.graph.externalLink",
    "oneNoteWebUrl": "microsoft.graph.externalLink"
   }
  },
  "microsoft.graph.numberColumn": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "decimalPlaces": null,
    "displayAs": null,
    "maximum": "ReferenceNumeric",
    "minimum": "ReferenceNumeric"
   }
  },
  "microsoft.graph.oAuth2PermissionGrant": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "clientId": null,
    "consentType": null,
    "id": null,
    "principalId": null,
    "resourceId": null,
    "scope": null
   }
  },
  "microsoft.graph.objectIdentity": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "issuer": null,
    "issuerAssignedId": null,
    "signInType": null
   }
  },
  "microsoft.graph.offerShiftRequest": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "assignedTo": "microsoft.graph.scheduleChangeRequestActor",
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "id": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "managerActionDateTime": null,
    "managerActionMessage": null,
    "managerUserId": null,
    "recipientActionDateTime": null,
    "recipientActionMessage": null,
    "recipientUserId": null,
    "senderDateTime": null,
    "senderMessage": null,
    "senderShiftId": null,
    "senderUserId": null,
    "state": "microsoft.graph.scheduleChangeState"
   }
  },
  "microsoft.graph.onPremisesExtensionAttributes": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "extensionAttribute1": null,
    "extensionAttribute10": null,
    "extensionAttribute11": null,
    "extensionAttribute12": null,
    "extensionAttribute13": null,
    "extensionAttribute14": null,
    "extensionAttribute15": null,
    "extensionAttribute2": null,
    "extensionAttribute3": null,
    "extensionAttribute4": null,
    "extensionAttribute5": null,
    "extensionAttribute6": null,
    "extensionAttribute7": null,
    "extensionAttribute8": null,
    "extensionAttribute9": null
   }
  },
  "microsoft.graph.onPremisesProvisioningError": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "category": null,
    "occurredDateTime": null,
    "propertyCausingError": null,
    "value": null
   }
  },
  "microsoft.graph.onPremisesSyncBehavior": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "isCloudManaged": null
   }
  },
  "microsoft.graph.onenote": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "notebooks": "microsoft.graph.notebook",
    "operations": "microsoft.graph.onenoteOperation",
    "pages": "microsoft.graph.onenotePage",
    "resources": "microsoft.graph.onenoteResource",
    "sectionGroups": "microsoft.graph.sectionGroup",
    "sections": "microsoft.graph.onenoteSection"
   }
  },
  "microsoft.graph.onenoteOperation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "error": "microsoft.graph.onenoteOperationError",
    "id": null,
    "lastActionDateTime": null,
    "percentComplete": null,
    "resourceId": null,
    "resourceLocation": null,
    "status": "microsoft.graph.operationStatus"
   }
  },
  "microsoft.graph.onenoteOperationError": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "code": null,
    "message": null
   }
  },
  "microsoft.graph.onenotePage": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "content": null,
    "contentUrl": null,
    "createdByAppId": null,
    "createdDateTime": null,
    "id": null,
    "lastModifiedDateTime": null,
    "level": null,
    "links": "microsoft.graph.pageLinks",
    "order": null,
    "parentNotebook": "microsoft.graph.notebook",
    "parentSection": "microsoft.graph.onenoteSection",
    "self": null,
    "title": null,
    "userTags": null
   }
  },
  "microsoft.graph.onenoteResource": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "content": null,
    "contentUrl": null,
    "id": null,
    "self": null
   }
  },
  "microsoft.graph.onenoteSection": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "displayName": null,
    "id": null,
    "isDefault": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "links": "microsoft.graph.sectionLinks",
    "pages": "microsoft.graph.onenotePage",
    "pagesUrl": null,
    "parentNotebook": "microsoft.graph.notebook",
    "parentSectionGroup": "microsoft.graph.sectionGroup",
    "self": null
   }
  },
  "microsoft.graph.onenoteUserRole": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.onlineMeeting": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowAttendeeToEnableCamera": null,
    "allowAttendeeToEnableMic": null,
    "allowBreakoutRooms": null,
    "allowCopyingAndSharingMeetingContent": null,
    "allowLiveShare": "microsoft.graph.meetingLiveShareOptions",
    "allowMeetingChat": "microsoft.graph.meetingChatMode",
    "allowParticipantsToChangeName": null,
    "allowPowerPointSharing": null,
    "allowRecording": null,
    "allowTeamworkReactions": null,
    "allowTranscription": null,
    "allowWhiteboard": null,
    "allowedLobbyAdmitters": "microsoft.graph.allowedLobbyAdmitterRoles",
    "allowedPresenters": "microsoft.graph.onlineMeetingPresenters",
    "attendanceReports": "microsoft.graph.meetingAttendanceReport",
    "attendeeReport": null,
    "audioConferencing": "microsoft.graph.audioConferencing",
    "broadcastSettings": "microsoft.graph.broadcastMeetingSettings",
    "chatInfo": "microsoft.graph.chatInfo",
    "chatRestrictions": "microsoft.graph.chatRestrictions",
    "cloudVideoInteropInfo": "microsoft.graph.cloudVideoInteropInfo",
    "creationDateTime": null,
    "endDateTime": null,
    "expiryDateTime": null,
    "externalId": null,
    "id": null,
    "isBroadcast": null,
    "isEndToEndEncryptionEnabled": null,
    "isEntryExitAnnounced": null,
    "joinInformation": "microsoft.graph.itemBody",
    "joinMeetingIdSettings": "microsoft.graph.joinMeetingIdSettings",
    "joinWebUrl": null,
    "lobbyBypassSettings": "microsoft.graph.lobbyBypassSettings",
    "meetingOptionsWebUrl": null,
    "meetingSpokenLanguageTag": null,
    "meetingTemplateId": null,
    "meetingType": "microsoft.graph.onlineMeetingType",
    "participants": "microsoft.graph.meetingParticipants",
    "recordAutomatically": null,
    "recordings": "microsoft.graph.callRecording",
    "sensitivityLabelAssignment": "microsoft.graph.onlineMeetingSensitivityLabelAssignment",
    "shareMeetingChatHistoryDefault": "microsoft.graph.meetingChatHistoryDefaultMode",
    "startDateTime": null,
    "subject": null,
    "transcripts": "microsoft.graph.callTranscript",
    "videoTeleconferenceId": null,
    "watermarkProtection": "microsoft.graph.watermarkProtectionValues"
   }
  },
  "microsoft.graph.onlineMeetingInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "conferenceId": null,
    "joinUrl": null,
    "phones": "microsoft.graph.phone",
    "quickDial": null,
    "tollFreeNumbers": null,
    "tollNumber": null
   }
  },
  "microsoft.graph.onlineMeetingPresenters": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.onlineMeetingProviderType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.onlineMeetingRole": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.onlineMeetingSensitivityLabelAssignment": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "sensitivityLabelId": null
   }
  },
  "microsoft.graph.onlineMeetingType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.openShift": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "draftOpenShift": "microsoft.graph.openShiftItem",
    "id": null,
    "isStagedForDeletion": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "schedulingGroupId": null,
    "sharedOpenShift": "microsoft.graph.openShiftItem"
   }
  },
  "microsoft.graph.openShiftChangeRequest": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "assignedTo": "microsoft.graph.scheduleChangeRequestActor",
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "id": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "managerActionDateTime": null,
    "managerActionMessage": null,
    "managerUserId": null,
    "openShiftId": null,
    "senderDateTime": null,
    "senderMessage": null,
    "senderUserId": null,
    "state": "microsoft.graph.scheduleChangeState"
   }
  },
  "microsoft.graph.openShiftItem": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "activities": "microsoft.graph.shiftActivity",
    "displayName": null,
    "endDateTime": null,
    "notes": null,
    "openSlotCount": null,
    "startDateTime": null,
    "theme": "microsoft.graph.scheduleEntityTheme"
   }
  },
  "microsoft.graph.operatingSystemSpecifications": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "operatingSystemPlatform": null,
    "operatingSystemVersion": null
   }
  },
  "microsoft.graph.operationError": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "code": null,
    "message": null
   }
  },
  "microsoft.graph.operationStatus": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.outOfOfficeSettings": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "isOutOfOffice": null,
    "message": null
   }
  },
  "microsoft.graph.outlookCategory": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "color": "microsoft.graph.categoryColor",
    "displayName": null,
    "id": null
   }
  },
  "microsoft.graph.outlookGeoCoordinates": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "accuracy": "ReferenceNumeric",
    "altitude": "ReferenceNumeric",
    "altitudeAccuracy": "ReferenceNumeric",
    "latitude": "ReferenceNumeric",
    "longitude": "ReferenceNumeric"
   }
  },
  "microsoft.graph.outlookUser": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "masterCategories": "microsoft.graph.outlookCategory"
   }
  },
  "microsoft.graph.package": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "type": null
   }
  },
  "microsoft.graph.pageLayoutType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.pageLinks": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "oneNoteClientUrl": "microsoft.graph.externalLink",
    "oneNoteWebUrl": "microsoft.graph.externalLink"
   }
  },
  "microsoft.graph.passkeyType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.passwordAuthenticationMethod": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "id": null,
    "password": null
   }
  },
  "microsoft.graph.passwordProfile": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "forceChangePasswordNextSignIn": null,
    "forceChangePasswordNextSignInWithMfa": null,
    "password": null
   }
  },
  "microsoft.graph.patternedRecurrence": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "pattern": "microsoft.graph.recurrencePattern",
    "range": "microsoft.graph.recurrenceRange"
   }
  },
  "microsoft.graph.pendingContentUpdate": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "queuedDateTime": null
   }
  },
  "microsoft.graph.pendingOperations": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "pendingContentUpdate": "microsoft.graph.pendingContentUpdate"
   }
  },
  "microsoft.graph.permission": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "expirationDateTime": null,
    "grantedTo": "microsoft.graph.identitySet",
    "grantedToIdentities": "microsoft.graph.identitySet",
    "grantedToIdentitiesV2": "microsoft.graph.sharePointIdentitySet",
    "grantedToV2": "microsoft.graph.sharePointIdentitySet",
    "hasPassword": null,
    "id": null,
    "inheritedFrom": "microsoft.graph.itemReference",
    "invitation": "microsoft.graph.sharingInvitation",
    "link": "microsoft.graph.sharingLink",
    "roles": null,
    "shareId": null
   }
  },
  "microsoft.graph.person": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "birthday": null,
    "companyName": null,
    "department": null,
    "displayName": null,
    "givenName": null,
    "id": null,
    "imAddress": null,
    "isFavorite": null,
    "jobTitle": null,
    "officeLocation": null,
    "personNotes": null,
    "personType": "microsoft.graph.personType",
    "phones": "microsoft.graph.phone",
    "postalAddresses": "microsoft.graph.location",
    "profession": null,
    "scoredEmailAddresses": "microsoft.graph.scoredEmailAddress",
    "surname": null,
    "userPrincipalName": null,
    "websites": "microsoft.graph.website",
    "yomiCompany": null
   }
  },
  "microsoft.graph.personOrGroupColumn": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowMultipleSelection": null,
    "chooseFromType": null,
    "displayAs": null
   }
  },
  "microsoft.graph.personType": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "class": null,
    "subclass": null
   }
  },
  "microsoft.graph.phone": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "language": null,
    "number": null,
    "region": null,
    "type": "microsoft.graph.phoneType"
   }
  },
  "microsoft.graph.phoneAuthenticationMethod": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "id": null,
    "phoneNumber": null,
    "phoneType": "microsoft.graph.authenticationPhoneType",
    "smsSignInState": "microsoft.graph.authenticationMethodSignInState"
   }
  },
  "microsoft.graph.phoneType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.photo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "cameraMake": null,
    "cameraModel": null,
    "exposureDenominator": "ReferenceNumeric",
    "exposureNumerator": "ReferenceNumeric",
    "fNumber": "ReferenceNumeric",
    "focalLength": "ReferenceNumeric",
    "iso": null,
    "orientation": null,
    "takenDateTime": null
   }
  },
  "microsoft.graph.physicalAddress": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "city": null,
    "countryOrRegion": null,
    "postalCode": null,
    "state": null,
    "street": null
   }
  },
  "microsoft.graph.pinnedChatMessageInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "message": "microsoft.graph.chatMessage"
   }
  },
  "microsoft.graph.plannerAppliedCategories": {
   "open": true,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.plannerAssignedToTaskBoardTaskFormat": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "orderHintsByAssignee": "microsoft.graph.plannerOrderHintsByAssignee",
    "unassignedOrderHint": null
   }
  },
  "microsoft.graph.plannerAssignment": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "assignedBy": "microsoft.graph.identitySet",
    "assignedDateTime": null,
    "orderHint": null
   }
  },
  "microsoft.graph.plannerAssignments": {
   "open": true,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.plannerBucket": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "name": null,
    "orderHint": null,
    "planId": null,
    "tasks": "microsoft.graph.plannerTask"
   }
  },
  "microsoft.graph.plannerBucketTaskBoardTaskFormat": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "orderHint": null
   }
  },
  "microsoft.graph.plannerCategoryDescriptions": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "category1": null,
    "category10": null,
    "category11": null,
    "category12": null,
    "category13": null,
    "category14": null,
    "category15": null,
    "category16": null,
    "category17": null,
    "category18": null,
    "category19": null,
    "category2": null,
    "category20": null,
    "category21": null,
    "category22": null,
    "category23": null,
    "category24": null,
    "category25": null,
    "category3": null,
    "category4": null,
    "category5": null,
    "category6": null,
    "category7": null,
    "category8": null,
    "category9": null
   }
  },
  "microsoft.graph.plannerChecklistItem": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "isChecked": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "orderHint": null,
    "title": null
   }
  },
  "microsoft.graph.plannerChecklistItems": {
   "open": true,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.plannerContainerType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.plannerExternalReference": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "alias": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "previewPriority": null,
    "type": null
   }
  },
  "microsoft.graph.plannerExternalReferences": {
   "open": true,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.plannerGroup": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "plans": "microsoft.graph.plannerPlan"
   }
  },
  "microsoft.graph.plannerOrderHintsByAssignee": {
   "open": true,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.plannerPlan": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "buckets": "microsoft.graph.plannerBucket",
    "container": "microsoft.graph.plannerPlanContainer",
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "details": "microsoft.graph.plannerPlanDetails",
    "id": null,
    "owner": null,
    "tasks": "microsoft.graph.plannerTask",
    "title": null
   }
  },
  "microsoft.graph.plannerPlanContainer": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "containerId": null,
    "type": "microsoft.graph.plannerContainerType",
    "url": null
   }
  },
  "microsoft.graph.plannerPlanDetails": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "categoryDescriptions": "microsoft.graph.plannerCategoryDescriptions",
    "id": null,
    "sharedWith": "microsoft.graph.plannerUserIds"
   }
  },
  "microsoft.graph.plannerPreviewType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.plannerProgressTaskBoardTaskFormat": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "orderHint": null
   }
  },
  "microsoft.graph.plannerTask": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "activeChecklistItemCount": null,
    "appliedCategories": "microsoft.graph.plannerAppliedCategories",
    "assignedToTaskBoardFormat": "microsoft.graph.plannerAssignedToTaskBoardTaskFormat",
    "assigneePriority": null,
    "assignments": "microsoft.graph.plannerAssignments",
    "bucketId": null,
    "bucketTaskBoardFormat": "microsoft.graph.plannerBucketTaskBoardTaskFormat",
    "checklistItemCount": null,
    "completedBy": "microsoft.graph.identitySet",
    "completedDateTime": null,
    "conversationThreadId": null,
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "details": "microsoft.graph.plannerTaskDetails",
    "dueDateTime": null,
    "hasDescription": null,
    "id": null,
    "orderHint": null,
    "percentComplete": null,
    "planId": null,
    "previewType": "microsoft.graph.plannerPreviewType",
    "priority": null,
    "progressTaskBoardFormat": "microsoft.graph.plannerProgressTaskBoardTaskFormat",
    "referenceCount": null,
    "startDateTime": null,
    "title": null
   }
  },
  "microsoft.graph.plannerTaskDetails": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "checklist": "microsoft.graph.plannerChecklistItems",
    "description": null,
    "id": null,
    "previewType": "microsoft.graph.plannerPreviewType",
    "references": "microsoft.graph.plannerExternalReferences"
   }
  },
  "microsoft.graph.plannerUser": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "plans": "microsoft.graph.plannerPlan",
    "tasks": "microsoft.graph.plannerTask"
   }
  },
  "microsoft.graph.plannerUserIds": {
   "open": false,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.platformCredentialAuthenticationMethod": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "device": "microsoft.graph.device",
    "displayName": null,
    "id": null,
    "keyStrength": "microsoft.graph.authenticationMethodKeyStrength",
    "platform": "microsoft.graph.authenticationMethodPlatform"
   }
  },
  "microsoft.graph.policyLocation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "value": null
   }
  },
  "microsoft.graph.policyPlatformType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.post": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "attachments": "microsoft.graph.attachment",
    "body": "microsoft.graph.itemBody",
    "categories": null,
    "changeKey": null,
    "conversationId": null,
    "conversationThreadId": null,
    "createdDateTime": null,
    "extensions": "microsoft.graph.extension",
    "from": "microsoft.graph.recipient",
    "hasAttachments": null,
    "id": null,
    "inReplyTo": "microsoft.graph.post",
    "lastModifiedDateTime": null,
    "multiValueExtendedProperties": "microsoft.graph.multiValueLegacyExtendedProperty",
    "newParticipants": "microsoft.graph.recipient",
    "receivedDateTime": null,
    "sender": "microsoft.graph.recipient",
    "singleValueExtendedProperties": "microsoft.graph.singleValueLegacyExtendedProperty"
   }
  },
  "microsoft.graph.presence": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "activity": null,
    "availability": null,
    "id": null,
    "outOfOfficeSettings": "microsoft.graph.outOfOfficeSettings",
    "sequenceNumber": null,
    "statusMessage": "microsoft.graph.presenceStatusMessage",
    "workLocation": "microsoft.graph.userWorkLocation"
   }
  },
  "microsoft.graph.presenceStatusMessage": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "expiryDateTime": "microsoft.graph.dateTimeTimeZone",
    "message": "microsoft.graph.itemBody",
    "publishedDateTime": null
   }
  },
  "microsoft.graph.printColorMode": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.printConnector": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "appVersion": null,
    "displayName": null,
    "fullyQualifiedDomainName": null,
    "id": null,
    "location": "microsoft.graph.printerLocation",
    "operatingSystem": null,
    "registeredDateTime": null
   }
  },
  "microsoft.graph.printDocument": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "contentType": null,
    "displayName": null,
    "downloadedDateTime": null,
    "id": null,
    "size": null,
    "uploadedDateTime": null
   }
  },
  "microsoft.graph.printDuplexMode": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.printEvent": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.printFinishing": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.printJob": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "acknowledgedDateTime": null,
    "configuration": "microsoft.graph.printJobConfiguration",
    "createdBy": "microsoft.graph.userIdentity",
    "createdDateTime": null,
    "documents": "microsoft.graph.printDocument",
    "errorCode": null,
    "id": null,
    "isFetchable": null,
    "redirectedFrom": null,
    "redirectedTo": null,
    "status": "microsoft.graph.printJobStatus",
    "tasks": "microsoft.graph.printTask"
   }
  },
  "microsoft.graph.printJobConfiguration": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "collate": null,
    "colorMode": "microsoft.graph.printColorMode",
    "copies": null,
    "dpi": null,
    "duplexMode": "microsoft.graph.printDuplexMode",
    "feedOrientation": "microsoft.graph.printerFeedOrientation",
    "finishings": "microsoft.graph.printFinishing",
    "fitPdfToPage": null,
    "inputBin": null,
    "margin": "microsoft.graph.printMargin",
    "mediaSize": null,
    "mediaType": null,
    "multipageLayout": "microsoft.graph.printMultipageLayout",
    "orientation": "microsoft.graph.printOrientation",
    "outputBin": null,
    "pageRanges": "microsoft.graph.integerRange",
    "pagesPerSheet": null,
    "quality": "microsoft.graph.printQuality",
    "scaling": "microsoft.graph.printScaling"
   }
  },
  "microsoft.graph.printJobProcessingState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.printJobStateDetail": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.printJobStatus": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "description": null,
    "details": "microsoft.graph.printJobStateDetail",
    "isAcquiredByPrinter": null,
    "state": "microsoft.graph.printJobProcessingState"
   }
  },
  "microsoft.graph.printMargin": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "bottom": null,
    "left": null,
    "right": null,
    "top": null
   }
  },
  "microsoft.graph.printMultipageLayout": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.printOrientation": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.printQuality": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.printScaling": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.printTask": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "definition": "microsoft.graph.printTaskDefinition",
    "id": null,
    "parentUrl": null,
    "status": "microsoft.graph.printTaskStatus",
    "trigger": "microsoft.graph.printTaskTrigger"
   }
  },
  "microsoft.graph.printTaskDefinition": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdBy": "microsoft.graph.appIdentity",
    "displayName": null,
    "id": null,
    "tasks": "microsoft.graph.printTask"
   }
  },
  "microsoft.graph.printTaskProcessingState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.printTaskStatus": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "description": null,
    "state": "microsoft.graph.printTaskProcessingState"
   }
  },
  "microsoft.graph.printTaskTrigger": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "definition": "microsoft.graph.printTaskDefinition",
    "event": "microsoft.graph.printEvent",
    "id": null
   }
  },
  "microsoft.graph.printer": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "capabilities": "microsoft.graph.printerCapabilities",
    "connectors": "microsoft.graph.printConnector",
    "defaults": "microsoft.graph.printerDefaults",
    "displayName": null,
    "hasPhysicalDevice": null,
    "id": null,
    "isAcceptingJobs": null,
    "isShared": null,
    "jobs": "microsoft.graph.printJob",
    "lastSeenDateTime": null,
    "location": "microsoft.graph.printerLocation",
    "manufacturer": null,
    "model": null,
    "registeredDateTime": null,
    "shares": "microsoft.graph.printerShare",
    "status": "microsoft.graph.printerStatus",
    "taskTriggers": "microsoft.graph.printTaskTrigger"
   }
  },
  "microsoft.graph.printerCapabilities": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "bottomMargins": null,
    "collation": null,
    "colorModes": "microsoft.graph.printColorMode",
    "contentTypes": null,
    "copiesPerJob": "microsoft.graph.integerRange",
    "dpis": null,
    "duplexModes": "microsoft.graph.printDuplexMode",
    "feedOrientations": "microsoft.graph.printerFeedOrientation",
    "finishings": "microsoft.graph.printFinishing",
    "inputBins": null,
    "isColorPrintingSupported": null,
    "isPageRangeSupported": null,
    "leftMargins": null,
    "mediaColors": null,
    "mediaSizes": null,
    "mediaTypes": null,
    "multipageLayouts": "microsoft.graph.printMultipageLayout",
    "orientations": "microsoft.graph.printOrientation",
    "outputBins": null,
    "pagesPerSheet": null,
    "qualities": "microsoft.graph.printQuality",
    "rightMargins": null,
    "scalings": "microsoft.graph.printScaling",
    "supportsFitPdfToPage": null,
    "topMargins": null
   }
  },
  "microsoft.graph.printerDefaults": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "colorMode": "microsoft.graph.printColorMode",
    "contentType": null,
    "copiesPerJob": null,
    "dpi": null,
    "duplexMode": "microsoft.graph.printDuplexMode",
    "finishings": "microsoft.graph.printFinishing",
    "fitPdfToPage": null,
    "inputBin": null,
    "mediaColor": null,
    "mediaSize": null,
    "mediaType": null,
    "multipageLayout": "microsoft.graph.printMultipageLayout",
    "orientation": "microsoft.graph.printOrientation",
    "outputBin": null,
    "pagesPerSheet": null,
    "quality": "microsoft.graph.printQuality",
    "scaling": "microsoft.graph.printScaling"
   }
  },
  "microsoft.graph.printerFeedOrientation": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.printerLocation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "altitudeInMeters": null,
    "building": null,
    "city": null,
    "countryOrRegion": null,
    "floor": null,
    "floorDescription": null,
    "latitude": "ReferenceNumeric",
    "longitude": "ReferenceNumeric",
    "organization": null,
    "postalCode": null,
    "roomDescription": null,
    "roomName": null,
    "site": null,
    "stateOrProvince": null,
    "streetAddress": null,
    "subdivision": null,
    "subunit": null
   }
  },
  "microsoft.graph.printerProcessingState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.printerProcessingStateDetail": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.printerShare": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowAllUsers": null,
    "allowedGroups": "microsoft.graph.group",
    "allowedUsers": "microsoft.graph.user",
    "capabilities": "microsoft.graph.printerCapabilities",
    "createdDateTime": null,
    "defaults": "microsoft.graph.printerDefaults",
    "displayName": null,
    "id": null,
    "isAcceptingJobs": null,
    "jobs": "microsoft.graph.printJob",
    "location": "microsoft.graph.printerLocation",
    "manufacturer": null,
    "model": null,
    "printer": "microsoft.graph.printer",
    "status": "microsoft.graph.printerStatus",
    "viewPoint": "microsoft.graph.printerShareViewpoint"
   }
  },
  "microsoft.graph.printerShareViewpoint": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "lastUsedDateTime": null
   }
  },
  "microsoft.graph.printerStatus": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "description": null,
    "details": "microsoft.graph.printerProcessingStateDetail",
    "state": "microsoft.graph.printerProcessingState"
   }
  },
  "microsoft.graph.processContentMetadataBase": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "content": "microsoft.graph.contentBase",
    "contentCategory": "microsoft.graph.contentCategory",
    "correlationId": null,
    "createdDateTime": null,
    "identifier": null,
    "isTruncated": null,
    "length": null,
    "modifiedDateTime": null,
    "name": null,
    "sensitivityLabels": "microsoft.graph.currentLabel",
    "sequenceNumber": null
   }
  },
  "microsoft.graph.processContentRequest": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "activityMetadata": "microsoft.graph.activityMetadata",
    "contentEntries": "microsoft.graph.processContentMetadataBase",
    "deviceMetadata": "microsoft.graph.deviceMetadata",
    "integratedAppMetadata": "microsoft.graph.integratedApplicationMetadata",
    "protectedAppMetadata": "microsoft.graph.protectedApplicationMetadata"
   }
  },
  "microsoft.graph.profilePhoto": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "height": null,
    "id": null,
    "width": null
   }
  },
  "microsoft.graph.protectedApplicationMetadata": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "applicationLocation": "microsoft.graph.policyLocation",
    "name": null,
    "version": null
   }
  },
  "microsoft.graph.provisionedPlan": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "capabilityStatus": null,
    "provisioningStatus": null,
    "service": null
   }
  },
  "microsoft.graph.publicError": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "code": null,
    "details": "microsoft.graph.publicErrorDetail",
    "innerError": "microsoft.graph.publicInnerError",
    "message": null,
    "target": null
   }
  },
  "microsoft.graph.publicErrorDetail": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "code": null,
    "message": null,
    "target": null
   }
  },
  "microsoft.graph.publicInnerError": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "code": null,
    "details": "microsoft.graph.publicErrorDetail",
    "message": null,
    "target": null
   }
  },
  "microsoft.graph.publicationFacet": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "checkedOutBy": "microsoft.graph.identitySet",
    "level": null,
    "versionId": null
   }
  },
  "microsoft.graph.quota": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "deleted": null,
    "remaining": null,
    "state": null,
    "storagePlanInformation": "microsoft.graph.storagePlanInformation",
    "total": null,
    "used": null
   }
  },
  "microsoft.graph.recipient": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "emailAddress": "microsoft.graph.emailAddress"
   }
  },
  "microsoft.graph.recurrencePattern": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "dayOfMonth": null,
    "daysOfWeek": "microsoft.graph.dayOfWeek",
    "firstDayOfWeek": "microsoft.graph.dayOfWeek",
    "index": "microsoft.graph.weekIndex",
    "interval": null,
    "month": null,
    "type": "microsoft.graph.recurrencePatternType"
   }
  },
  "microsoft.graph.recurrencePatternType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.recurrenceRange": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "endDate": null,
    "numberOfOccurrences": null,
    "recurrenceTimeZone": null,
    "startDate": null,
    "type": "microsoft.graph.recurrenceRangeType"
   }
  },
  "microsoft.graph.recurrenceRangeType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.remoteItem": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "file": "microsoft.graph.file",
    "fileSystemInfo": "microsoft.graph.fileSystemInfo",
    "folder": "microsoft.graph.folder",
    "id": null,
    "image": "microsoft.graph.image",
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "name": null,
    "package": "microsoft.graph.package",
    "parentReference": "microsoft.graph.itemReference",
    "shared": "microsoft.graph.shared",
    "sharepointIds": "microsoft.graph.sharepointIds",
    "size": null,
    "specialFolder": "microsoft.graph.specialFolder",
    "video": "microsoft.graph.video",
    "webDavUrl": null,
    "webUrl": null
   }
  },
  "microsoft.graph.resourceAccountKeyAuthenticationMethod": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "device": "microsoft.graph.device",
    "displayName": null,
    "id": null
   }
  },
  "microsoft.graph.resourceReference": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "type": null,
    "webUrl": null
   }
  },
  "microsoft.graph.resourceSpecificPermissionGrant": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "clientAppId": null,
    "clientId": null,
    "deletedDateTime": null,
    "id": null,
    "permission": null,
    "permissionType": null,
    "resourceAppId": null
   }
  },
  "microsoft.graph.resourceVisualization": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "containerDisplayName": null,
    "containerType": null,
    "containerWebUrl": null,
    "mediaType": null,
    "previewImageUrl": null,
    "previewText": null,
    "title": null,
    "type": null
   }
  },
  "microsoft.graph.responseStatus": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "response": "microsoft.graph.responseType",
    "time": null
   }
  },
  "microsoft.graph.responseType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.resultTemplateOption": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "enableResultTemplate": null
   }
  },
  "microsoft.graph.retentionLabelSettings": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "behaviorDuringRetentionPeriod": "microsoft.graph.security.behaviorDuringRetentionPeriod",
    "isContentUpdateAllowed": null,
    "isDeleteAllowed": null,
    "isLabelUpdateAllowed": null,
    "isMetadataUpdateAllowed": null,
    "isRecordLocked": null
   }
  },
  "microsoft.graph.richLongRunningOperation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "error": "microsoft.graph.publicError",
    "id": null,
    "lastActionDateTime": null,
    "percentageComplete": null,
    "resourceId": null,
    "resourceLocation": null,
    "status": "microsoft.graph.longRunningOperationStatus",
    "statusDetail": null,
    "type": null
   }
  },
  "microsoft.graph.root": {
   "open": false,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.schedule": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "dayNotes": "microsoft.graph.dayNote",
    "enabled": null,
    "id": null,
    "isActivitiesIncludedWhenCopyingShiftsEnabled": null,
    "offerShiftRequests": "microsoft.graph.offerShiftRequest",
    "offerShiftRequestsEnabled": null,
    "openShiftChangeRequests": "microsoft.graph.openShiftChangeRequest",
    "openShifts": "microsoft.graph.openShift",
    "openShiftsEnabled": null,
    "provisionStatus": "microsoft.graph.operationStatus",
    "provisionStatusCode": null,
    "schedulingGroups": "microsoft.graph.schedulingGroup",
    "shifts": "microsoft.graph.shift",
    "startDayOfWeek": "microsoft.graph.dayOfWeek",
    "swapShiftsChangeRequests": "microsoft.graph.swapShiftsChangeRequest",
    "swapShiftsRequestsEnabled": null,
    "timeCards": "microsoft.graph.timeCard",
    "timeClockEnabled": null,
    "timeClockSettings": "microsoft.graph.timeClockSettings",
    "timeOffReasons": "microsoft.graph.timeOffReason",
    "timeOffRequests": "microsoft.graph.timeOffRequest",
    "timeOffRequestsEnabled": null,
    "timeZone": null,
    "timesOff": "microsoft.graph.timeOff",
    "workforceIntegrationIds": null
   }
  },
  "microsoft.graph.scheduleChangeRequestActor": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.scheduleChangeState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.scheduleEntityTheme": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.schedulingGroup": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "code": null,
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "displayName": null,
    "id": null,
    "isActive": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "userIds": null
   }
  },
  "microsoft.graph.scopedRoleMembership": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "administrativeUnitId": null,
    "id": null,
    "roleId": null,
    "roleMemberInfo": "microsoft.graph.identity"
   }
  },
  "microsoft.graph.scoredEmailAddress": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "address": null,
    "itemId": null,
    "relevanceScore": "ReferenceNumeric",
    "selectionLikelihood": "microsoft.graph.selectionLikelihoodInfo"
   }
  },
  "microsoft.graph.searchAlterationOptions": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "enableModification": null,
    "enableSuggestion": null
   }
  },
  "microsoft.graph.searchContent": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.searchQuery": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "queryString": null,
    "queryTemplate": null
   }
  },
  "microsoft.graph.searchRequest": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "aggregationFilters": null,
    "aggregations": "microsoft.graph.aggregationOption",
    "collapseProperties": "microsoft.graph.collapseProperty",
    "contentSources": null,
    "enableTopResults": null,
    "entityTypes": "microsoft.graph.entityType",
    "fields": null,
    "from": null,
    "query": "microsoft.graph.searchQuery",
    "queryAlterationOptions": "microsoft.graph.searchAlterationOptions",
    "region": null,
    "resultTemplateOptions": "microsoft.graph.resultTemplateOption",
    "sharePointOneDriveOptions": "microsoft.graph.sharePointOneDriveOptions",
    "size": null,
    "sortProperties": "microsoft.graph.sortProperty"
   }
  },
  "microsoft.graph.searchResult": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "onClickTelemetryUrl": null
   }
  },
  "microsoft.graph.sectionGroup": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "displayName": null,
    "id": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "parentNotebook": "microsoft.graph.notebook",
    "parentSectionGroup": "microsoft.graph.sectionGroup",
    "sectionGroups": "microsoft.graph.sectionGroup",
    "sectionGroupsUrl": null,
    "sections": "microsoft.graph.onenoteSection",
    "sectionsUrl": null,
    "self": null
   }
  },
  "microsoft.graph.sectionLinks": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "oneNoteClientUrl": "microsoft.graph.externalLink",
    "oneNoteWebUrl": "microsoft.graph.externalLink"
   }
  },
  "microsoft.graph.security.behaviorDuringRetentionPeriod": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.selectionLikelihoodInfo": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.sensitivity": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.sensitivityLabel": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "actionSource": "microsoft.graph.labelActionSource",
    "applicationMode": "microsoft.graph.applicationMode",
    "autoTooltip": null,
    "description": null,
    "displayName": null,
    "hasProtection": null,
    "id": null,
    "isDefault": null,
    "isEndpointProtectionEnabled": null,
    "isScopedToUser": null,
    "locale": null,
    "name": null,
    "priority": null,
    "rights": "microsoft.graph.usageRightsIncluded",
    "sublabels": "microsoft.graph.sensitivityLabel",
    "toolTip": null
   }
  },
  "microsoft.graph.servicePlanInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "appliesTo": null,
    "provisioningStatus": null,
    "servicePlanId": null,
    "servicePlanName": null
   }
  },
  "microsoft.graph.serviceProvisioningError": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "isResolved": null,
    "serviceInstance": null
   }
  },
  "microsoft.graph.serviceStorageQuotaBreakdown": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "id": null,
    "manageWebUrl": null,
    "used": null
   }
  },
  "microsoft.graph.settingSource": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "id": null,
    "sourceType": "microsoft.graph.settingSourceType"
   }
  },
  "microsoft.graph.settingSourceType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.settingValue": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "name": null,
    "value": null
   }
  },
  "microsoft.graph.sharePointGroupIdentity": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "id": null,
    "principalId": null,
    "title": null
   }
  },
  "microsoft.graph.sharePointIdentity": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "id": null,
    "loginName": null
   }
  },
  "microsoft.graph.sharePointIdentitySet": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "application": "microsoft.graph.identity",
    "device": "microsoft.graph.identity",
    "group": "microsoft.graph.identity",
    "sharePointGroup": "microsoft.graph.sharePointGroupIdentity",
    "siteGroup": "microsoft.graph.sharePointIdentity",
    "siteUser": "microsoft.graph.sharePointIdentity",
    "user": "microsoft.graph.identity"
   }
  },
  "microsoft.graph.sharePointOneDriveOptions": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "includeContent": "microsoft.graph.searchContent"
   }
  },
  "microsoft.graph.shared": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "owner": "microsoft.graph.identitySet",
    "scope": null,
    "sharedBy": "microsoft.graph.identitySet",
    "sharedDateTime": null
   }
  },
  "microsoft.graph.sharedInsight": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "lastShared": "microsoft.graph.sharingDetail",
    "lastSharedMethod": "microsoft.graph.entity",
    "resource": "microsoft.graph.entity",
    "resourceReference": "microsoft.graph.resourceReference",
    "resourceVisualization": "microsoft.graph.resourceVisualization",
    "sharingHistory": "microsoft.graph.sharingDetail"
   }
  },
  "microsoft.graph.sharedWithChannelTeamInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowedMembers": "microsoft.graph.conversationMember",
    "displayName": null,
    "id": null,
    "isHostTeam": null,
    "team": "microsoft.graph.team",
    "tenantId": null
   }
  },
  "microsoft.graph.sharepointIds": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "listId": null,
    "listItemId": null,
    "listItemUniqueId": null,
    "siteId": null,
    "siteUrl": null,
    "tenantId": null,
    "webId": null
   }
  },
  "microsoft.graph.sharingDetail": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "sharedBy": "microsoft.graph.insightIdentity",
    "sharedDateTime": null,
    "sharingReference": "microsoft.graph.resourceReference",
    "sharingSubject": null,
    "sharingType": null
   }
  },
  "microsoft.graph.sharingInvitation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "email": null,
    "invitedBy": "microsoft.graph.identitySet",
    "redeemedBy": null,
    "signInRequired": null
   }
  },
  "microsoft.graph.sharingLink": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "application": "microsoft.graph.identity",
    "preventsDownload": null,
    "scope": null,
    "type": null,
    "webHtml": null,
    "webUrl": null
   }
  },
  "microsoft.graph.shift": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "draftShift": "microsoft.graph.shiftItem",
    "id": null,
    "isStagedForDeletion": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "schedulingGroupId": null,
    "sharedShift": "microsoft.graph.shiftItem",
    "userId": null
   }
  },
  "microsoft.graph.shiftActivity": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "code": null,
    "displayName": null,
    "endDateTime": null,
    "isPaid": null,
    "startDateTime": null,
    "theme": "microsoft.graph.scheduleEntityTheme"
   }
  },
  "microsoft.graph.shiftAvailability": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "recurrence": "microsoft.graph.patternedRecurrence",
    "timeSlots": "microsoft.graph.timeRange",
    "timeZone": null
   }
  },
  "microsoft.graph.shiftItem": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "activities": "microsoft.graph.shiftActivity",
    "displayName": null,
    "endDateTime": null,
    "notes": null,
    "startDateTime": null,
    "theme": "microsoft.graph.scheduleEntityTheme"
   }
  },
  "microsoft.graph.shiftPreferences": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "availability": "microsoft.graph.shiftAvailability",
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "id": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null
   }
  },
  "microsoft.graph.signInActivity": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "lastNonInteractiveSignInDateTime": null,
    "lastNonInteractiveSignInRequestId": null,
    "lastSignInDateTime": null,
    "lastSignInRequestId": null,
    "lastSuccessfulSignInDateTime": null,
    "lastSuccessfulSignInRequestId": null
   }
  },
  "microsoft.graph.singleValueExtendedProperty": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "value": null
   }
  },
  "microsoft.graph.singleValueLegacyExtendedProperty": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "value": null
   }
  },
  "microsoft.graph.site": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "analytics": "microsoft.graph.itemAnalytics",
    "columns": "microsoft.graph.columnDefinition",
    "contentTypes": "microsoft.graph.contentType",
    "createdBy": "microsoft.graph.identitySet",
    "createdByUser": "microsoft.graph.user",
    "createdDateTime": null,
    "description": null,
    "displayName": null,
    "drive": "microsoft.graph.drive",
    "drives": "microsoft.graph.drive",
    "eTag": null,
    "error": "microsoft.graph.publicError",
    "externalColumns": "microsoft.graph.columnDefinition",
    "id": null,
    "isPersonalSite": null,
    "items": "microsoft.graph.baseItem",
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedByUser": "microsoft.graph.user",
    "lastModifiedDateTime": null,
    "lists": "microsoft.graph.list",
    "name": null,
    "onenote": "microsoft.graph.onenote",
    "operations": "microsoft.graph.richLongRunningOperation",
    "pages": "microsoft.graph.baseSitePage",
    "parentReference": "microsoft.graph.itemReference",
    "permissions": "microsoft.graph.permission",
    "root": "microsoft.graph.root",
    "sharepointIds": "microsoft.graph.sharepointIds",
    "siteCollection": "microsoft.graph.siteCollection",
    "sites": "microsoft.graph.site",
    "termStore": "microsoft.graph.termStore.store",
    "termStores": "microsoft.graph.termStore.store",
    "webUrl": null
   }
  },
  "microsoft.graph.siteArchivalDetails": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "archiveStatus": "microsoft.graph.siteArchiveStatus"
   }
  },
  "microsoft.graph.siteArchiveStatus": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.siteCollection": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "archivalDetails": "microsoft.graph.siteArchivalDetails",
    "dataLocationCode": null,
    "hostname": null,
    "root": "microsoft.graph.root"
   }
  },
  "microsoft.graph.sizeRange": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "maximumSize": null,
    "minimumSize": null
   }
  },
  "microsoft.graph.softwareOathAuthenticationMethod": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "id": null,
    "secretKey": null
   }
  },
  "microsoft.graph.sortProperty": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "isDescending": null,
    "name": null
   }
  },
  "microsoft.graph.specialFolder": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "name": null
   }
  },
  "microsoft.graph.status": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.storagePlanInformation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "upgradeAvailable": null
   }
  },
  "microsoft.graph.subscription": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "applicationId": null,
    "changeType": null,
    "clientState": null,
    "creatorId": null,
    "encryptionCertificate": null,
    "encryptionCertificateId": null,
    "expirationDateTime": null,
    "id": null,
    "includeResourceData": null,
    "latestSupportedTlsVersion": null,
    "lifecycleNotificationUrl": null,
    "notificationQueryOptions": null,
    "notificationUrl": null,
    "notificationUrlAppId": null,
    "resource": null,
    "vapidPublicKey": null,
    "webPushEncryptionP256dhPublicKey": null,
    "webPushEncryptionSecret": null
   }
  },
  "microsoft.graph.swapShiftsChangeRequest": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "assignedTo": "microsoft.graph.scheduleChangeRequestActor",
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "id": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "managerActionDateTime": null,
    "managerActionMessage": null,
    "managerUserId": null,
    "recipientActionDateTime": null,
    "recipientActionMessage": null,
    "recipientShiftId": null,
    "recipientUserId": null,
    "senderDateTime": null,
    "senderMessage": null,
    "senderShiftId": null,
    "senderUserId": null,
    "state": "microsoft.graph.scheduleChangeState"
   }
  },
  "microsoft.graph.systemFacet": {
   "open": false,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.targetedChatMessage": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "attachments": "microsoft.graph.chatMessageAttachment",
    "body": "microsoft.graph.itemBody",
    "channelIdentity": "microsoft.graph.channelIdentity",
    "chatId": null,
    "createdDateTime": null,
    "deletedDateTime": null,
    "etag": null,
    "eventDetail": "microsoft.graph.eventMessageDetail",
    "from": "microsoft.graph.chatMessageFromIdentitySet",
    "hostedContents": "microsoft.graph.chatMessageHostedContent",
    "id": null,
    "importance": "microsoft.graph.chatMessageImportance",
    "lastEditedDateTime": null,
    "lastModifiedDateTime": null,
    "locale": null,
    "mentions": "microsoft.graph.chatMessageMention",
    "messageHistory": "microsoft.graph.chatMessageHistoryItem",
    "messageType": "microsoft.graph.chatMessageType",
    "policyViolation": "microsoft.graph.chatMessagePolicyViolation",
    "reactions": "microsoft.graph.chatMessageReaction",
    "recipient": "microsoft.graph.identity",
    "replies": "microsoft.graph.chatMessage",
    "replyToId": null,
    "subject": null,
    "summary": null,
    "webUrl": null
   }
  },
  "microsoft.graph.taskFileAttachment": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "contentBytes": null,
    "contentType": null,
    "id": null,
    "lastModifiedDateTime": null,
    "name": null,
    "size": null
   }
  },
  "microsoft.graph.taskStatus": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.team": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allChannels": "microsoft.graph.channel",
    "channels": "microsoft.graph.channel",
    "classification": null,
    "createdDateTime": null,
    "description": null,
    "displayName": null,
    "firstChannelName": null,
    "funSettings": "microsoft.graph.teamFunSettings",
    "group": "microsoft.graph.group",
    "guestSettings": "microsoft.graph.teamGuestSettings",
    "id": null,
    "incomingChannels": "microsoft.graph.channel",
    "installedApps": "microsoft.graph.teamsAppInstallation",
    "internalId": null,
    "isArchived": null,
    "memberSettings": "microsoft.graph.teamMemberSettings",
    "members": "microsoft.graph.conversationMember",
    "messagingSettings": "microsoft.graph.teamMessagingSettings",
    "operations": "microsoft.graph.teamsAsyncOperation",
    "permissionGrants": "microsoft.graph.resourceSpecificPermissionGrant",
    "photo": "microsoft.graph.profilePhoto",
    "primaryChannel": "microsoft.graph.channel",
    "schedule": "microsoft.graph.schedule",
    "specialization": "microsoft.graph.teamSpecialization",
    "summary": "microsoft.graph.teamSummary",
    "tags": "microsoft.graph.teamworkTag",
    "template": "microsoft.graph.teamsTemplate",
    "tenantId": null,
    "visibility": "microsoft.graph.teamVisibilityType",
    "webUrl": null
   }
  },
  "microsoft.graph.teamFunSettings": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowCustomMemes": null,
    "allowGiphy": null,
    "allowStickersAndMemes": null,
    "giphyContentRating": "microsoft.graph.giphyRatingType"
   }
  },
  "microsoft.graph.teamGuestSettings": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowCreateUpdateChannels": null,
    "allowDeleteChannels": null
   }
  },
  "microsoft.graph.teamMemberSettings": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowAddRemoveApps": null,
    "allowCreatePrivateChannels": null,
    "allowCreateUpdateChannels": null,
    "allowCreateUpdateRemoveConnectors": null,
    "allowCreateUpdateRemoveTabs": null,
    "allowDeleteChannels": null
   }
  },
  "microsoft.graph.teamMessagingSettings": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowChannelMentions": null,
    "allowOwnerDeleteMessages": null,
    "allowTeamMentions": null,
    "allowUserDeleteMessages": null,
    "allowUserEditMessages": null
   }
  },
  "microsoft.graph.teamSpecialization": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.teamSummary": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "guestsCount": null,
    "membersCount": null,
    "ownersCount": null
   }
  },
  "microsoft.graph.teamVisibilityType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.teamsApp": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "appDefinitions": "microsoft.graph.teamsAppDefinition",
    "displayName": null,
    "distributionMethod": "microsoft.graph.teamsAppDistributionMethod",
    "externalId": null,
    "id": null
   }
  },
  "microsoft.graph.teamsAppAuthorization": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "clientAppId": null,
    "requiredPermissionSet": "microsoft.graph.teamsAppPermissionSet"
   }
  },
  "microsoft.graph.teamsAppDefinition": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "authorization": "microsoft.graph.teamsAppAuthorization",
    "bot": "microsoft.graph.teamworkBot",
    "createdBy": "microsoft.graph.identitySet",
    "description": null,
    "displayName": null,
    "id": null,
    "lastModifiedDateTime": null,
    "publishingState": "microsoft.graph.teamsAppPublishingState",
    "shortDescription": null,
    "teamsAppId": null,
    "version": null
   }
  },
  "microsoft.graph.teamsAppDistributionMethod": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.teamsAppInstallation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "consentedPermissionSet": "microsoft.graph.teamsAppPermissionSet",
    "id": null,
    "teamsApp": "microsoft.graph.teamsApp",
    "teamsAppDefinition": "microsoft.graph.teamsAppDefinition"
   }
  },
  "microsoft.graph.teamsAppPermissionSet": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "resourceSpecificPermissions": "microsoft.graph.teamsAppResourceSpecificPermission"
   }
  },
  "microsoft.graph.teamsAppPublishingState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.teamsAppResourceSpecificPermission": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "permissionType": "microsoft.graph.teamsAppResourceSpecificPermissionType",
    "permissionValue": null
   }
  },
  "microsoft.graph.teamsAppResourceSpecificPermissionType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.teamsAsyncOperation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "attemptsCount": null,
    "createdDateTime": null,
    "error": "microsoft.graph.operationError",
    "id": null,
    "lastActionDateTime": null,
    "operationType": "microsoft.graph.teamsAsyncOperationType",
    "status": "microsoft.graph.teamsAsyncOperationStatus",
    "targetResourceId": null,
    "targetResourceLocation": null
   }
  },
  "microsoft.graph.teamsAsyncOperationStatus": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.teamsAsyncOperationType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.teamsTab": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "configuration": "microsoft.graph.teamsTabConfiguration",
    "displayName": null,
    "id": null,
    "teamsApp": "microsoft.graph.teamsApp",
    "webUrl": null
   }
  },
  "microsoft.graph.teamsTabConfiguration": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "contentUrl": null,
    "entityId": null,
    "removeUrl": null,
    "websiteUrl": null
   }
  },
  "microsoft.graph.teamsTemplate": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null
   }
  },
  "microsoft.graph.teamworkBot": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null
   }
  },
  "microsoft.graph.teamworkConversationIdentity": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "conversationIdentityType": "microsoft.graph.teamworkConversationIdentityType",
    "displayName": null,
    "id": null
   }
  },
  "microsoft.graph.teamworkConversationIdentityType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.teamworkOnlineMeetingInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "calendarEventId": null,
    "joinWebUrl": null,
    "organizer": "microsoft.graph.teamworkUserIdentity"
   }
  },
  "microsoft.graph.teamworkTag": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "description": null,
    "displayName": null,
    "id": null,
    "memberCount": null,
    "members": "microsoft.graph.teamworkTagMember",
    "tagType": "microsoft.graph.teamworkTagType",
    "teamId": null
   }
  },
  "microsoft.graph.teamworkTagMember": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "id": null,
    "tenantId": null,
    "userId": null
   }
  },
  "microsoft.graph.teamworkTagType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.teamworkUserIdentity": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "id": null,
    "tenantId": null,
    "userIdentityType": "microsoft.graph.teamworkUserIdentityType"
   }
  },
  "microsoft.graph.teamworkUserIdentityType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.temporaryAccessPassAuthenticationMethod": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "id": null,
    "isUsable": null,
    "isUsableOnce": null,
    "lifetimeInMinutes": null,
    "methodUsabilityReason": null,
    "startDateTime": null,
    "temporaryAccessPass": null
   }
  },
  "microsoft.graph.termColumn": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowMultipleValues": null,
    "parentTerm": "microsoft.graph.termStore.term",
    "showFullyQualifiedName": null,
    "termSet": "microsoft.graph.termStore.set"
   }
  },
  "microsoft.graph.termStore.group": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "description": null,
    "displayName": null,
    "id": null,
    "parentSiteId": null,
    "scope": "microsoft.graph.termStore.termGroupScope",
    "sets": "microsoft.graph.termStore.set"
   }
  },
  "microsoft.graph.termStore.localizedDescription": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "description": null,
    "languageTag": null
   }
  },
  "microsoft.graph.termStore.localizedLabel": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "isDefault": null,
    "languageTag": null,
    "name": null
   }
  },
  "microsoft.graph.termStore.localizedName": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "languageTag": null,
    "name": null
   }
  },
  "microsoft.graph.termStore.relation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "fromTerm": "microsoft.graph.termStore.term",
    "id": null,
    "relationship": "microsoft.graph.termStore.relationType",
    "set": "microsoft.graph.termStore.set",
    "toTerm": "microsoft.graph.termStore.term"
   }
  },
  "microsoft.graph.termStore.relationType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.termStore.set": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "children": "microsoft.graph.termStore.term",
    "createdDateTime": null,
    "description": null,
    "id": null,
    "localizedNames": "microsoft.graph.termStore.localizedName",
    "parentGroup": "microsoft.graph.termStore.group",
    "properties": "microsoft.graph.keyValue",
    "relations": "microsoft.graph.termStore.relation",
    "terms": "microsoft.graph.termStore.term"
   }
  },
  "microsoft.graph.termStore.store": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "defaultLanguageTag": null,
    "groups": "microsoft.graph.termStore.group",
    "id": null,
    "languageTags": null,
    "sets": "microsoft.graph.termStore.set"
   }
  },
  "microsoft.graph.termStore.term": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "children": "microsoft.graph.termStore.term",
    "createdDateTime": null,
    "descriptions": "microsoft.graph.termStore.localizedDescription",
    "id": null,
    "labels": "microsoft.graph.termStore.localizedLabel",
    "lastModifiedDateTime": null,
    "properties": "microsoft.graph.keyValue",
    "relations": "microsoft.graph.termStore.relation",
    "set": "microsoft.graph.termStore.set"
   }
  },
  "microsoft.graph.termStore.termGroupScope": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.textColumn": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowMultipleLines": null,
    "appendChangesToExistingText": null,
    "linesForEditing": null,
    "maxLength": null,
    "textType": null
   }
  },
  "microsoft.graph.thumbnail": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "content": null,
    "height": null,
    "sourceItemId": null,
    "url": null,
    "width": null
   }
  },
  "microsoft.graph.thumbnailColumn": {
   "open": false,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.thumbnailSet": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "large": "microsoft.graph.thumbnail",
    "medium": "microsoft.graph.thumbnail",
    "small": "microsoft.graph.thumbnail",
    "source": "microsoft.graph.thumbnail"
   }
  },
  "microsoft.graph.timeCard": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "breaks": "microsoft.graph.timeCardBreak",
    "clockInEvent": "microsoft.graph.timeCardEvent",
    "clockOutEvent": "microsoft.graph.timeCardEvent",
    "confirmedBy": "microsoft.graph.confirmedBy",
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "id": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "notes": "microsoft.graph.itemBody",
    "originalEntry": "microsoft.graph.timeCardEntry",
    "state": "microsoft.graph.timeCardState",
    "userId": null
   }
  },
  "microsoft.graph.timeCardBreak": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "breakId": null,
    "end": "microsoft.graph.timeCardEvent",
    "notes": "microsoft.graph.itemBody",
    "start": "microsoft.graph.timeCardEvent"
   }
  },
  "microsoft.graph.timeCardEntry": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "breaks": "microsoft.graph.timeCardBreak",
    "clockInEvent": "microsoft.graph.timeCardEvent",
    "clockOutEvent": "microsoft.graph.timeCardEvent"
   }
  },
  "microsoft.graph.timeCardEvent": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "dateTime": null,
    "isAtApprovedLocation": null,
    "notes": "microsoft.graph.itemBody"
   }
  },
  "microsoft.graph.timeCardState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.timeClockSettings": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "approvedLocation": "microsoft.graph.geoCoordinates"
   }
  },
  "microsoft.graph.timeOff": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "draftTimeOff": "microsoft.graph.timeOffItem",
    "id": null,
    "isStagedForDeletion": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "sharedTimeOff": "microsoft.graph.timeOffItem",
    "userId": null
   }
  },
  "microsoft.graph.timeOffDetails": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "isAllDay": null,
    "subject": null
   }
  },
  "microsoft.graph.timeOffItem": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "endDateTime": null,
    "startDateTime": null,
    "theme": "microsoft.graph.scheduleEntityTheme",
    "timeOffReasonId": null
   }
  },
  "microsoft.graph.timeOffReason": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "code": null,
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "displayName": null,
    "iconType": "microsoft.graph.timeOffReasonIconType",
    "id": null,
    "isActive": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null
   }
  },
  "microsoft.graph.timeOffReasonIconType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.timeOffRequest": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "assignedTo": "microsoft.graph.scheduleChangeRequestActor",
    "createdBy": "microsoft.graph.identitySet",
    "createdDateTime": null,
    "endDateTime": null,
    "id": null,
    "lastModifiedBy": "microsoft.graph.identitySet",
    "lastModifiedDateTime": null,
    "managerActionDateTime": null,
    "managerActionMessage": null,
    "managerUserId": null,
    "senderDateTime": null,
    "senderMessage": null,
    "senderUserId": null,
    "startDateTime": null,
    "state": "microsoft.graph.scheduleChangeState",
    "timeOffReasonId": null
   }
  },
  "microsoft.graph.timeRange": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "endTime": null,
    "startTime": null
   }
  },
  "microsoft.graph.timeSlot": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "end": "microsoft.graph.dateTimeTimeZone",
    "start": "microsoft.graph.dateTimeTimeZone"
   }
  },
  "microsoft.graph.timeZoneBase": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "name": null
   }
  },
  "microsoft.graph.todo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "lists": "microsoft.graph.todoTaskList"
   }
  },
  "microsoft.graph.todoTask": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "attachmentSessions": "microsoft.graph.attachmentSession",
    "attachments": "microsoft.graph.attachmentBase",
    "body": "microsoft.graph.itemBody",
    "bodyLastModifiedDateTime": null,
    "categories": null,
    "checklistItems": "microsoft.graph.checklistItem",
    "completedDateTime": "microsoft.graph.dateTimeTimeZone",
    "createdDateTime": null,
    "dueDateTime": "microsoft.graph.dateTimeTimeZone",
    "extensions": "microsoft.graph.extension",
    "hasAttachments": null,
    "id": null,
    "importance": "microsoft.graph.importance",
    "isReminderOn": null,
    "lastModifiedDateTime": null,
    "linkedResources": "microsoft.graph.linkedResource",
    "recurrence": "microsoft.graph.patternedRecurrence",
    "reminderDateTime": "microsoft.graph.dateTimeTimeZone",
    "singleValueExtendedProperties": "microsoft.graph.singleValueExtendedProperty",
    "startDateTime": "microsoft.graph.dateTimeTimeZone",
    "status": "microsoft.graph.taskStatus",
    "title": null
   }
  },
  "microsoft.graph.todoTaskList": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "extensions": "microsoft.graph.extension",
    "id": null,
    "isOwner": null,
    "isShared": null,
    "singleValueExtendedProperties": "microsoft.graph.singleValueExtendedProperty",
    "tasks": "microsoft.graph.todoTask",
    "wellknownListName": "microsoft.graph.wellknownListName"
   }
  },
  "microsoft.graph.trending": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "lastModifiedDateTime": null,
    "resource": "microsoft.graph.entity",
    "resourceReference": "microsoft.graph.resourceReference",
    "resourceVisualization": "microsoft.graph.resourceVisualization",
    "weight": "ReferenceNumeric"
   }
  },
  "microsoft.graph.unifiedStorageQuota": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "deleted": null,
    "id": null,
    "manageWebUrl": null,
    "remaining": null,
    "services": "microsoft.graph.serviceStorageQuotaBreakdown",
    "state": null,
    "total": null,
    "used": null
   }
  },
  "microsoft.graph.usageDetails": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "lastAccessedDateTime": null,
    "lastModifiedDateTime": null
   }
  },
  "microsoft.graph.usageRights": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.usageRightsIncluded": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "ownerEmail": null,
    "userEmail": null,
    "value": "microsoft.graph.usageRights"
   }
  },
  "microsoft.graph.usedInsight": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "lastUsed": "microsoft.graph.usageDetails",
    "resource": "microsoft.graph.entity",
    "resourceReference": "microsoft.graph.resourceReference",
    "resourceVisualization": "microsoft.graph.resourceVisualization"
   }
  },
  "microsoft.graph.user": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "aboutMe": null,
    "accountEnabled": null,
    "activities": "microsoft.graph.userActivity",
    "adhocCalls": "microsoft.graph.adhocCall",
    "ageGroup": null,
    "agreementAcceptances": "microsoft.graph.agreementAcceptance",
    "appRoleAssignments": "microsoft.graph.appRoleAssignment",
    "assignedLicenses": "microsoft.graph.assignedLicense",
    "assignedPlans": "microsoft.graph.assignedPlan",
    "authentication": "microsoft.graph.authentication",
    "authorizationInfo": "microsoft.graph.authorizationInfo",
    "birthday": null,
    "businessPhones": null,
    "calendar": "microsoft.graph.calendar",
    "calendarGroups": "microsoft.graph.calendarGroup",
    "calendarView": "microsoft.graph.event",
    "calendars": "microsoft.graph.calendar",
    "chats": "microsoft.graph.chat",
    "city": null,
    "cloudClipboard": "microsoft.graph.cloudClipboardRoot",
    "cloudPCs": "microsoft.graph.cloudPC",
    "companyName": null,
    "consentProvidedForMinor": null,
    "contactFolders": "microsoft.graph.contactFolder",
    "contacts": "microsoft.graph.contact",
    "country": null,
    "createdDateTime": null,
    "createdObjects": "microsoft.graph.directoryObject",
    "creationType": null,
    "customSecurityAttributes": "microsoft.graph.customSecurityAttributeValue",
    "dataSecurityAndGovernance": "microsoft.graph.userDataSecurityAndGovernance",
    "deletedDateTime": null,
    "department": null,
    "deviceEnrollmentLimit": null,
    "deviceManagementTroubleshootingEvents": "microsoft.graph.deviceManagementTroubleshootingEvent",
    "directReports": "microsoft.graph.directoryObject",
    "displayName": null,
    "drive": "microsoft.graph.drive",
    "drives": "microsoft.graph.drive",
    "employeeExperience": "microsoft.graph.employeeExperienceUser",
    "employeeHireDate": null,
    "employeeId": null,
    "employeeLeaveDateTime": null,
    "employeeOrgData": "microsoft.graph.employeeOrgData",
    "employeeType": null,
    "events": "microsoft.graph.event",
    "extensions": "microsoft.graph.extension",
    "externalUserState": null,
    "externalUserStateChangeDateTime": null,
    "faxNumber": null,
    "followedSites": "microsoft.graph.site",
    "givenName": null,
    "hireDate": null,
    "id": null,
    "identities": "microsoft.graph.objectIdentity",
    "identityParentId": null,
    "imAddresses": null,
    "inferenceClassification": "microsoft.graph.inferenceClassification",
    "insights": "microsoft.graph.itemInsights",
    "interests": null,
    "isManagementRestricted": null,
    "isResourceAccount": null,
    "jobTitle": null,
    "joinedTeams": "microsoft.graph.team",
    "lastPasswordChangeDateTime": null,
    "legalAgeGroupClassification": null,
    "licenseAssignmentStates": "microsoft.graph.licenseAssignmentState",
    "licenseDetails": "microsoft.graph.licenseDetails",
    "mail": null,
    "mailFolders": "microsoft.graph.mailFolder",
    "mailNickname": null,
    "mailboxSettings": "microsoft.graph.mailboxSettings",
    "managedAppRegistrations": "microsoft.graph.managedAppRegistration",
    "managedDevices": "microsoft.graph.managedDevice",
    "manager": "microsoft.graph.directoryObject",
    "memberOf": "microsoft.graph.directoryObject",
    "messages": "microsoft.graph.message",
    "mobilePhone": null,
    "mySite": null,
    "notes": "microsoft.graph.note",
    "oauth2PermissionGrants": "microsoft.graph.oAuth2PermissionGrant",
    "officeLocation": null,
    "onPremisesDistinguishedName": null,
    "onPremisesDomainName": null,
    "onPremisesExtensionAttributes": "microsoft.graph.onPremisesExtensionAttributes",
    "onPremisesImmutableId": null,
    "onPremisesLastSyncDateTime": null,
    "onPremisesProvisioningErrors": "microsoft.graph.onPremisesProvisioningError",
    "onPremisesSamAccountName": null,
    "onPremisesSecurityIdentifier": null,
    "onPremisesSyncBehavior": "microsoft.graph.onPremisesSyncBehavior",
    "onPremisesSyncEnabled": null,
    "onPremisesUserPrincipalName": null,
    "onenote": "microsoft.graph.onenote",
    "onlineMeetings": "microsoft.graph.onlineMeeting",
    "otherMails": null,
    "outlook": "microsoft.graph.outlookUser",
    "ownedDevices": "microsoft.graph.directoryObject",
    "ownedObjects": "microsoft.graph.directoryObject",
    "passwordPolicies": null,
    "passwordProfile": "microsoft.graph.passwordProfile",
    "pastProjects": null,
    "people": "microsoft.graph.person",
    "permissionGrants": "microsoft.graph.resourceSpecificPermissionGrant",
    "photo": "microsoft.graph.profilePhoto",
    "photos": "microsoft.graph.profilePhoto",
    "planner": "microsoft.graph.plannerUser",
    "postalCode": null,
    "preferredDataLocation": null,
    "preferredLanguage": null,
    "preferredName": null,
    "presence": "microsoft.graph.presence",
    "print": "microsoft.graph.userPrint",
    "provisionedPlans": "microsoft.graph.provisionedPlan",
    "proxyAddresses": null,
    "registeredDevices": "microsoft.graph.directoryObject",
    "responsibilities": null,
    "schools": null,
    "scopedRoleMemberOf": "microsoft.graph.scopedRoleMembership",
    "securityIdentifier": null,
    "serviceProvisioningErrors": "microsoft.graph.serviceProvisioningError",
    "settings": "microsoft.graph.userSettings",
    "showInAddressList": null,
    "signInActivity": "microsoft.graph.signInActivity",
    "signInSessionsValidFromDateTime": null,
    "skills": null,
    "solutions": "microsoft.graph.userSolutionRoot",
    "sponsorOf": "microsoft.graph.directoryObject",
    "sponsors": "microsoft.graph.directoryObject",
    "state": null,
    "streetAddress": null,
    "surname": null,
    "teamwork": "microsoft.graph.userTeamwork",
    "todo": "microsoft.graph.todo",
    "transitiveMemberOf": "microsoft.graph.directoryObject",
    "usageLocation": null,
    "userPrincipalName": null,
    "userType": null
   }
  },
  "microsoft.graph.userActivity": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "activationUrl": null,
    "activitySourceHost": null,
    "appActivityId": null,
    "appDisplayName": null,
    "contentInfo": null,
    "contentUrl": null,
    "createdDateTime": null,
    "expirationDateTime": null,
    "fallbackUrl": null,
    "historyItems": "microsoft.graph.activityHistoryItem",
    "id": null,
    "lastModifiedDateTime": null,
    "status": "microsoft.graph.status",
    "userTimezone": null,
    "visualElements": "microsoft.graph.visualInfo"
   }
  },
  "microsoft.graph.userActivityType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.userDataSecurityAndGovernance": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "activities": "microsoft.graph.activitiesContainer",
    "id": null,
    "protectionScopes": "microsoft.graph.userProtectionScopeContainer",
    "sensitivityLabels": "microsoft.graph.sensitivityLabel"
   }
  },
  "microsoft.graph.userIdentity": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "displayName": null,
    "id": null,
    "ipAddress": null,
    "userPrincipalName": null
   }
  },
  "microsoft.graph.userInsightsSettings": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "isEnabled": null
   }
  },
  "microsoft.graph.userPrint": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "recentPrinterShares": "microsoft.graph.printerShare"
   }
  },
  "microsoft.graph.userProtectionScopeContainer": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null
   }
  },
  "microsoft.graph.userPurpose": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.userScopeTeamsAppInstallation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "chat": "microsoft.graph.chat",
    "consentedPermissionSet": "microsoft.graph.teamsAppPermissionSet",
    "id": null,
    "teamsApp": "microsoft.graph.teamsApp",
    "teamsAppDefinition": "microsoft.graph.teamsAppDefinition"
   }
  },
  "microsoft.graph.userSettings": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "contributionToContentDiscoveryAsOrganizationDisabled": null,
    "contributionToContentDiscoveryDisabled": null,
    "exchange": "microsoft.graph.exchangeSettings",
    "id": null,
    "itemInsights": "microsoft.graph.userInsightsSettings",
    "shiftPreferences": "microsoft.graph.shiftPreferences",
    "storage": "microsoft.graph.userStorage",
    "windows": "microsoft.graph.windowsSetting",
    "workHoursAndLocations": "microsoft.graph.workHoursAndLocationsSetting"
   }
  },
  "microsoft.graph.userSolutionRoot": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "workingTimeSchedule": "microsoft.graph.workingTimeSchedule"
   }
  },
  "microsoft.graph.userStorage": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "quota": "microsoft.graph.unifiedStorageQuota"
   }
  },
  "microsoft.graph.userTeamwork": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "associatedTeams": "microsoft.graph.associatedTeamInfo",
    "id": null,
    "installedApps": "microsoft.graph.userScopeTeamsAppInstallation",
    "locale": null,
    "region": null
   }
  },
  "microsoft.graph.userWorkLocation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "placeId": null,
    "source": "microsoft.graph.workLocationSource",
    "workLocationType": "microsoft.graph.workLocationType"
   }
  },
  "microsoft.graph.video": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "audioBitsPerSample": null,
    "audioChannels": null,
    "audioFormat": null,
    "audioSamplesPerSecond": null,
    "bitrate": null,
    "duration": null,
    "fourCC": null,
    "frameRate": "ReferenceNumeric",
    "height": null,
    "width": null
   }
  },
  "microsoft.graph.virtualEventExternalInformation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "applicationId": null,
    "externalEventId": null
   }
  },
  "microsoft.graph.virtualEventExternalRegistrationInformation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "referrer": null,
    "registrationId": null
   }
  },
  "microsoft.graph.visualInfo": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "attribution": "microsoft.graph.imageInfo",
    "backgroundColor": null,
    "content": null,
    "description": null,
    "displayText": null
   }
  },
  "microsoft.graph.watermarkProtectionValues": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "isEnabledForContentSharing": null,
    "isEnabledForVideo": null
   }
  },
  "microsoft.graph.webauthnAuthenticationExtensionsClientOutputs": {
   "open": false,
   "properties": {
    "@odata.type": null
   }
  },
  "microsoft.graph.webauthnAuthenticatorAttestationResponse": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "attestationObject": null,
    "clientDataJSON": null
   }
  },
  "microsoft.graph.webauthnPublicKeyCredential": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "clientExtensionResults": "microsoft.graph.webauthnAuthenticationExtensionsClientOutputs",
    "id": null,
    "response": "microsoft.graph.webauthnAuthenticatorAttestationResponse"
   }
  },
  "microsoft.graph.website": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "address": null,
    "displayName": null,
    "type": "microsoft.graph.websiteType"
   }
  },
  "microsoft.graph.websiteType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.weekIndex": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.wellknownListName": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.windowsDefenderProductStatus": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.windowsDeviceHealthState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.windowsDeviceMalwareState": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "additionalInformationUrl": null,
    "category": "microsoft.graph.windowsMalwareCategory",
    "detectionCount": null,
    "displayName": null,
    "executionState": "microsoft.graph.windowsMalwareExecutionState",
    "id": null,
    "initialDetectionDateTime": null,
    "lastStateChangeDateTime": null,
    "severity": "microsoft.graph.windowsMalwareSeverity",
    "state": "microsoft.graph.windowsMalwareState",
    "threatState": "microsoft.graph.windowsMalwareThreatState"
   }
  },
  "microsoft.graph.windowsHelloForBusinessAuthenticationMethod": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "device": "microsoft.graph.device",
    "displayName": null,
    "id": null,
    "keyStrength": "microsoft.graph.authenticationMethodKeyStrength"
   }
  },
  "microsoft.graph.windowsMalwareCategory": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.windowsMalwareExecutionState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.windowsMalwareSeverity": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.windowsMalwareState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.windowsMalwareThreatState": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.windowsProtectionState": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "antiMalwareVersion": null,
    "controlledConfigurationEnabled": null,
    "detectedMalwareState": "microsoft.graph.windowsDeviceMalwareState",
    "deviceState": "microsoft.graph.windowsDeviceHealthState",
    "engineVersion": null,
    "fullScanOverdue": null,
    "fullScanRequired": null,
    "id": null,
    "isVirtualMachine": null,
    "lastFullScanDateTime": null,
    "lastFullScanSignatureVersion": null,
    "lastQuickScanDateTime": null,
    "lastQuickScanSignatureVersion": null,
    "lastReportedDateTime": null,
    "malwareProtectionEnabled": null,
    "networkInspectionSystemEnabled": null,
    "productStatus": "microsoft.graph.windowsDefenderProductStatus",
    "quickScanOverdue": null,
    "realTimeProtectionEnabled": null,
    "rebootRequired": null,
    "signatureUpdateOverdue": null,
    "signatureVersion": null,
    "tamperProtectionEnabled": null
   }
  },
  "microsoft.graph.windowsSetting": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "instances": "microsoft.graph.windowsSettingInstance",
    "payloadType": null,
    "settingType": "microsoft.graph.windowsSettingType",
    "windowsDeviceId": null
   }
  },
  "microsoft.graph.windowsSettingInstance": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "createdDateTime": null,
    "expirationDateTime": null,
    "id": null,
    "lastModifiedDateTime": null,
    "payload": null
   }
  },
  "microsoft.graph.windowsSettingType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.workHoursAndLocationsSetting": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "maxSharedWorkLocationDetails": "microsoft.graph.maxWorkLocationDetails",
    "occurrences": "microsoft.graph.workPlanOccurrence",
    "recurrences": "microsoft.graph.workPlanRecurrence"
   }
  },
  "microsoft.graph.workLocationSource": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.workLocationType": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.workPlanOccurrence": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "end": "microsoft.graph.dateTimeTimeZone",
    "id": null,
    "placeId": null,
    "recurrenceId": null,
    "start": "microsoft.graph.dateTimeTimeZone",
    "timeOffDetails": "microsoft.graph.timeOffDetails",
    "workLocationType": "microsoft.graph.workLocationType"
   }
  },
  "microsoft.graph.workPlanRecurrence": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "end": "microsoft.graph.dateTimeTimeZone",
    "id": null,
    "placeId": null,
    "recurrence": "microsoft.graph.patternedRecurrence",
    "start": "microsoft.graph.dateTimeTimeZone",
    "workLocationType": "microsoft.graph.workLocationType"
   }
  },
  "microsoft.graph.workbook": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "application": "microsoft.graph.workbookApplication",
    "comments": "microsoft.graph.workbookComment",
    "functions": "microsoft.graph.workbookFunctions",
    "id": null,
    "names": "microsoft.graph.workbookNamedItem",
    "operations": "microsoft.graph.workbookOperation",
    "tables": "microsoft.graph.workbookTable",
    "worksheets": "microsoft.graph.workbookWorksheet"
   }
  },
  "microsoft.graph.workbookApplication": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "calculationMode": null,
    "id": null
   }
  },
  "microsoft.graph.workbookChart": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "axes": "microsoft.graph.workbookChartAxes",
    "dataLabels": "microsoft.graph.workbookChartDataLabels",
    "format": "microsoft.graph.workbookChartAreaFormat",
    "height": "ReferenceNumeric",
    "id": null,
    "left": "ReferenceNumeric",
    "legend": "microsoft.graph.workbookChartLegend",
    "name": null,
    "series": "microsoft.graph.workbookChartSeries",
    "title": "microsoft.graph.workbookChartTitle",
    "top": "ReferenceNumeric",
    "width": "ReferenceNumeric",
    "worksheet": "microsoft.graph.workbookWorksheet"
   }
  },
  "microsoft.graph.workbookChartAreaFormat": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "fill": "microsoft.graph.workbookChartFill",
    "font": "microsoft.graph.workbookChartFont",
    "id": null
   }
  },
  "microsoft.graph.workbookChartAxes": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "categoryAxis": "microsoft.graph.workbookChartAxis",
    "id": null,
    "seriesAxis": "microsoft.graph.workbookChartAxis",
    "valueAxis": "microsoft.graph.workbookChartAxis"
   }
  },
  "microsoft.graph.workbookChartAxis": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "format": "microsoft.graph.workbookChartAxisFormat",
    "id": null,
    "majorGridlines": "microsoft.graph.workbookChartGridlines",
    "majorUnit": null,
    "maximum": null,
    "minimum": null,
    "minorGridlines": "microsoft.graph.workbookChartGridlines",
    "minorUnit": null,
    "title": "microsoft.graph.workbookChartAxisTitle"
   }
  },
  "microsoft.graph.workbookChartAxisFormat": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "font": "microsoft.graph.workbookChartFont",
    "id": null,
    "line": "microsoft.graph.workbookChartLineFormat"
   }
  },
  "microsoft.graph.workbookChartAxisTitle": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "format": "microsoft.graph.workbookChartAxisTitleFormat",
    "id": null,
    "text": null,
    "visible": null
   }
  },
  "microsoft.graph.workbookChartAxisTitleFormat": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "font": "microsoft.graph.workbookChartFont",
    "id": null
   }
  },
  "microsoft.graph.workbookChartDataLabelFormat": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "fill": "microsoft.graph.workbookChartFill",
    "font": "microsoft.graph.workbookChartFont",
    "id": null
   }
  },
  "microsoft.graph.workbookChartDataLabels": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "format": "microsoft.graph.workbookChartDataLabelFormat",
    "id": null,
    "position": null,
    "separator": null,
    "showBubbleSize": null,
    "showCategoryName": null,
    "showLegendKey": null,
    "showPercentage": null,
    "showSeriesName": null,
    "showValue": null
   }
  },
  "microsoft.graph.workbookChartFill": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null
   }
  },
  "microsoft.graph.workbookChartFont": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "bold": null,
    "color": null,
    "id": null,
    "italic": null,
    "name": null,
    "size": "ReferenceNumeric",
    "underline": null
   }
  },
  "microsoft.graph.workbookChartGridlines": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "format": "microsoft.graph.workbookChartGridlinesFormat",
    "id": null,
    "visible": null
   }
  },
  "microsoft.graph.workbookChartGridlinesFormat": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "line": "microsoft.graph.workbookChartLineFormat"
   }
  },
  "microsoft.graph.workbookChartLegend": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "format": "microsoft.graph.workbookChartLegendFormat",
    "id": null,
    "overlay": null,
    "position": null,
    "visible": null
   }
  },
  "microsoft.graph.workbookChartLegendFormat": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "fill": "microsoft.graph.workbookChartFill",
    "font": "microsoft.graph.workbookChartFont",
    "id": null
   }
  },
  "microsoft.graph.workbookChartLineFormat": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "color": null,
    "id": null
   }
  },
  "microsoft.graph.workbookChartPoint": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "format": "microsoft.graph.workbookChartPointFormat",
    "id": null,
    "value": null
   }
  },
  "microsoft.graph.workbookChartPointFormat": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "fill": "microsoft.graph.workbookChartFill",
    "id": null
   }
  },
  "microsoft.graph.workbookChartSeries": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "format": "microsoft.graph.workbookChartSeriesFormat",
    "id": null,
    "name": null,
    "points": "microsoft.graph.workbookChartPoint"
   }
  },
  "microsoft.graph.workbookChartSeriesFormat": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "fill": "microsoft.graph.workbookChartFill",
    "id": null,
    "line": "microsoft.graph.workbookChartLineFormat"
   }
  },
  "microsoft.graph.workbookChartTitle": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "format": "microsoft.graph.workbookChartTitleFormat",
    "id": null,
    "overlay": null,
    "text": null,
    "visible": null
   }
  },
  "microsoft.graph.workbookChartTitleFormat": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "fill": "microsoft.graph.workbookChartFill",
    "font": "microsoft.graph.workbookChartFont",
    "id": null
   }
  },
  "microsoft.graph.workbookComment": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "content": null,
    "contentType": null,
    "id": null,
    "replies": "microsoft.graph.workbookCommentReply"
   }
  },
  "microsoft.graph.workbookCommentReply": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "content": null,
    "contentType": null,
    "id": null
   }
  },
  "microsoft.graph.workbookFilter": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "criteria": "microsoft.graph.workbookFilterCriteria",
    "id": null
   }
  },
  "microsoft.graph.workbookFilterCriteria": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "color": null,
    "criterion1": null,
    "criterion2": null,
    "dynamicCriteria": null,
    "filterOn": null,
    "icon": "microsoft.graph.workbookIcon",
    "operator": null,
    "values": null
   }
  },
  "microsoft.graph.workbookFunctions": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null
   }
  },
  "microsoft.graph.workbookIcon": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "index": null,
    "set": null
   }
  },
  "microsoft.graph.workbookNamedItem": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "comment": null,
    "id": null,
    "name": null,
    "scope": null,
    "type": null,
    "value": null,
    "visible": null,
    "worksheet": "microsoft.graph.workbookWorksheet"
   }
  },
  "microsoft.graph.workbookOperation": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "error": "microsoft.graph.workbookOperationError",
    "id": null,
    "resourceLocation": null,
    "status": "microsoft.graph.workbookOperationStatus"
   }
  },
  "microsoft.graph.workbookOperationError": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "code": null,
    "innerError": "microsoft.graph.workbookOperationError",
    "message": null
   }
  },
  "microsoft.graph.workbookOperationStatus": {
   "open": true,
   "properties": {}
  },
  "microsoft.graph.workbookPivotTable": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "name": null,
    "worksheet": "microsoft.graph.workbookWorksheet"
   }
  },
  "microsoft.graph.workbookSortField": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "ascending": null,
    "color": null,
    "dataOption": null,
    "icon": "microsoft.graph.workbookIcon",
    "key": null,
    "sortOn": null
   }
  },
  "microsoft.graph.workbookTable": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "columns": "microsoft.graph.workbookTableColumn",
    "highlightFirstColumn": null,
    "highlightLastColumn": null,
    "id": null,
    "legacyId": null,
    "name": null,
    "rows": "microsoft.graph.workbookTableRow",
    "showBandedColumns": null,
    "showBandedRows": null,
    "showFilterButton": null,
    "showHeaders": null,
    "showTotals": null,
    "sort": "microsoft.graph.workbookTableSort",
    "style": null,
    "worksheet": "microsoft.graph.workbookWorksheet"
   }
  },
  "microsoft.graph.workbookTableColumn": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "filter": "microsoft.graph.workbookFilter",
    "id": null,
    "index": null,
    "name": null,
    "values": null
   }
  },
  "microsoft.graph.workbookTableRow": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "index": null,
    "values": null
   }
  },
  "microsoft.graph.workbookTableSort": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "fields": "microsoft.graph.workbookSortField",
    "id": null,
    "matchCase": null,
    "method": null
   }
  },
  "microsoft.graph.workbookWorksheet": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "charts": "microsoft.graph.workbookChart",
    "id": null,
    "name": null,
    "names": "microsoft.graph.workbookNamedItem",
    "pivotTables": "microsoft.graph.workbookPivotTable",
    "position": null,
    "protection": "microsoft.graph.workbookWorksheetProtection",
    "tables": "microsoft.graph.workbookTable",
    "visibility": null
   }
  },
  "microsoft.graph.workbookWorksheetProtection": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null,
    "options": "microsoft.graph.workbookWorksheetProtectionOptions",
    "protected": null
   }
  },
  "microsoft.graph.workbookWorksheetProtectionOptions": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "allowAutoFilter": null,
    "allowDeleteColumns": null,
    "allowDeleteRows": null,
    "allowFormatCells": null,
    "allowFormatColumns": null,
    "allowFormatRows": null,
    "allowInsertColumns": null,
    "allowInsertHyperlinks": null,
    "allowInsertRows": null,
    "allowPivotTables": null,
    "allowSort": null
   }
  },
  "microsoft.graph.workingHours": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "daysOfWeek": "microsoft.graph.dayOfWeek",
    "endTime": null,
    "startTime": null,
    "timeZone": "microsoft.graph.timeZoneBase"
   }
  },
  "microsoft.graph.workingTimeSchedule": {
   "open": false,
   "properties": {
    "@odata.type": null,
    "id": null
   }
  }
 },
 "source": {
  "commit": "ab170ed",
  "file": "openapi/v1.0/openapi.yaml",
  "repo": "https://github.com/microsoftgraph/msgraph-metadata"
 }
};

export interface OpenApiSubset {
  source: { repo: string; file: string; commit: string };
  paths: Record<string, Record<string, { summary: string; body?: { contentType: string; ref?: string; inline?: Record<string, string | null>; open?: boolean } | null } | null>>;
  pathAddressed: string[];
  schemas: Record<string, { properties: Record<string, string | null>; open: boolean }>;
}
