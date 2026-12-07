import Joi from 'joi';
import { password, objectId } from './custom.validation.js';

const yarnIssueNavigationSchema = Joi.alternatives().try(
  Joi.boolean(),
  Joi.object()
    .keys({
      'Issue for orders': Joi.boolean(),
      'Linking & sampling': Joi.boolean(),
      Linking: Joi.boolean(),
      Sampling: Joi.boolean(),
    })
    .unknown(true)
);

const tasksNavigationSchema = Joi.alternatives().try(
  Joi.boolean(),
  Joi.object().keys({
    'Task Manager': Joi.boolean(),
    'My Tasks': Joi.boolean(),
  })
);

const dashboardNavigationSchema = Joi.alternatives().try(
  Joi.boolean(),
  Joi.object()
    .keys({
      'Catalog Dashboard': Joi.boolean(),
      'Production Dashboard': Joi.boolean(),
      'Vendor Dashboard': Joi.boolean(),
      'Yarn Dashboard': Joi.boolean(),
      'Warehouse Dashboard': Joi.boolean(),
      'Sales & Order Dashboard': Joi.boolean(),
      'Article Dashboard': Joi.boolean(),
    })
    .unknown(true)
);


const reportsNavigationSchema = Joi.alternatives().try(
  Joi.boolean(),
  Joi.object()
    .keys({
      'Yarn Demand': Joi.boolean(),
      'Live Inventory': Joi.boolean(),
      'Yarn Stock Report': Joi.boolean(),
      'PO Analytics': Joi.boolean(),
      'Yarn Analytics': Joi.boolean(),
      'Invoice Report': Joi.boolean(),
      'Production order summary': Joi.boolean(),
      'Core Report': Joi.boolean(),
      'Backlog report': Joi.boolean(),
      'Daily production summary': Joi.boolean(),
      'Vendor daily production summary': Joi.boolean(),
      'Advanced Planning': Joi.boolean(),
      'Needle Wise Planning': Joi.boolean(),
      'Order Tracker': Joi.boolean(),
      'Warehouse stock': Joi.boolean(),
      'Inward report': Joi.boolean(),
      'Order fulfilment report': Joi.boolean(),
      'Return report': Joi.boolean(),
      'Article reports': Joi.boolean(),
      'Sales report': Joi.boolean(),
    })
    .unknown(true)
);

const createUser = {
  body: Joi.object().keys({
    email: Joi.string().required().email(),
    password: Joi.string().required().custom(password),
    name: Joi.string().required(),
    role: Joi.string().required().valid('user', 'accounts', 'admin', 'super_admin'),
    phoneNumber: Joi.string().allow(''),
    profilePicture: Joi.string().allow(''),
    dateOfBirth: Joi.date(),
    gender: Joi.string().valid('Male', 'Female', 'Other'),
    country: Joi.string().allow(''),
    timezone: Joi.string().default('UTC'),
    navigation: Joi.object().keys({
      Dashboard: dashboardNavigationSchema,
      Reports: reportsNavigationSchema,
      Catalog: Joi.object().keys({
        Items: Joi.boolean(),
        Categories: Joi.boolean(),
        'Raw Material': Joi.boolean(),
        Processes: Joi.boolean(),
        Attributes: Joi.boolean(),
        Machines: Joi.boolean(),
        'Needle Configuration': Joi.boolean(),
        'Team Master': Joi.boolean(),
        'Containers Master': Joi.boolean()
      }),
      Sales: Joi.object().keys({
        'All Sales': Joi.boolean(),
        'Master Sales': Joi.boolean()
      }),
      Stores: Joi.boolean(),
      Analytics: Joi.boolean(),
      'Replenishment Agent': Joi.boolean(),
      'File Manager': Joi.boolean(),
      'Help & Support': Joi.boolean(),
      Tasks: tasksNavigationSchema,
      Users: Joi.boolean(),
      'Sync Conflicts': Joi.boolean(),
      'Production Planning': Joi.object().keys({
        'Production Orders': Joi.boolean(),
        'Knitting Floor': Joi.boolean(),
        'Linking Floor': Joi.boolean(),
        'Checking Floor': Joi.boolean(),
        'Washing Floor': Joi.boolean(),
        'Boarding Floor': Joi.boolean(),
        'Final Checking Floor': Joi.boolean(),
        'Branding Floor': Joi.boolean(),
        'Re-Boarding Floor': Joi.boolean(),
        'Dispatch Floor': Joi.boolean(),
        'M4 Management': Joi.boolean(),
        'M2 Management': Joi.boolean(),
        'M3 Management': Joi.boolean(),
        'Machine Floor': Joi.boolean(),
        'Warehouse Floor': Joi.boolean()
      }),
      'Yarn Management': Joi.object().keys({
        'Dashboard': Joi.boolean(),
        'Inventory': Joi.boolean(),
        'Cataloguing': Joi.boolean(),
        'Analytics & reports': Joi.boolean(),
        'Purchase Management': Joi.object().keys({
          'Requisition list': Joi.boolean(),
          'Purchase Order': Joi.boolean(),
          'Purchase Order Recevied': Joi.boolean(),
          'Draft POs': Joi.boolean(),
          'PO Return': Joi.boolean(),
          'PO Return Challan': Joi.boolean(),
          'GRN History': Joi.boolean(),
          'Yarn QC': Joi.boolean(),
          'Yarn Storage': Joi.boolean(),
          'Yarn to Vendor': Joi.boolean()
        }),
        'Yarn Issue': yarnIssueNavigationSchema,
        'Yarn Return': Joi.boolean(),
        'Yarn Master': Joi.object().keys({
          'Brand': Joi.boolean(),
          'Yarn Type': Joi.boolean(),
          'Count/Size': Joi.boolean(),
          'Color': Joi.boolean(),
          'Blend': Joi.boolean()
        })
      }),
      'Warehouse Management': Joi.object().keys({
        'Orders': Joi.boolean(),
        'Inward': Joi.boolean(),
        'Clients': Joi.boolean(),
        'Pick&Pack': Joi.boolean(),
        'Scanning': Joi.boolean(),
        'Billing': Joi.boolean(),
        'Dispatch': Joi.boolean(),
        'Returns': Joi.boolean(),
        'Layout': Joi.boolean(),
        'Stock': Joi.boolean(),
        'Reports': Joi.boolean()
      }),
      'Vendor PO': Joi.object().keys({
        'Vendor List': Joi.boolean(),
        'Vendor PO Raise': Joi.boolean(),
        'Vendor PO Receive': Joi.boolean(),
        'Secondary Checking': Joi.boolean(),
        'Washing': Joi.boolean(),
        'Boarding': Joi.boolean(),
        'Branding': Joi.boolean(),
        'Final Checking': Joi.boolean(),
        'Dispatch': Joi.boolean(),
        'Counting & Dispatch': Joi.boolean(),
        'GRN': Joi.boolean(),
        'Vendor PO Return': Joi.boolean(),
        'Vendor PO Return Challan': Joi.boolean()
      })
    }).optional(),
  }),
};

const getUsers = {
  query: Joi.object()
    .keys({
      name: Joi.string(),
      role: Joi.string(),
      search: Joi.string(),
      sortBy: Joi.string(),
      sortOrder: Joi.string().valid('asc', 'desc').default('desc'),
      limit: Joi.number().integer(),
      page: Joi.number().integer(),
    })
    .unknown(true), // allow other query params (e.g. from frontend) without 400
};

const getUser = {
  params: Joi.object().keys({
    userId: Joi.string().custom(objectId),
  }),
};

const updateUser = {
  params: Joi.object().keys({
    userId: Joi.required().custom(objectId),
  }),
  body: Joi.object()
    .keys({
      email: Joi.string().email(),
      password: Joi.string().custom(password),
      name: Joi.string(),
      phoneNumber: Joi.string().allow(''),
      profilePicture: Joi.string().allow(''),
      dateOfBirth: Joi.date(),
      gender: Joi.string().valid('Male', 'Female', 'Other'),
      country: Joi.string().allow(''),
      timezone: Joi.string(),
      role: Joi.string().valid('user', 'accounts', 'admin', 'super_admin'),
      navigation: Joi.object().keys({
        Dashboard: dashboardNavigationSchema,
        Reports: reportsNavigationSchema,
        Catalog: Joi.object().keys({
          Items: Joi.boolean(),
          Categories: Joi.boolean(),
          'Raw Material': Joi.boolean(),
          Processes: Joi.boolean(),
          Attributes: Joi.boolean(),
          Machines: Joi.boolean(),
          'Needle Configuration': Joi.boolean(),
          'Team Master': Joi.boolean(),
          'Containers Master': Joi.boolean()
        }),
        Sales: Joi.object().keys({
          'All Sales': Joi.boolean(),
          'Master Sales': Joi.boolean()
        }),
        Stores: Joi.boolean(),
        Analytics: Joi.boolean(),
        'Replenishment Agent': Joi.boolean(),
        'File Manager': Joi.boolean(),
        'Help & Support': Joi.boolean(),
        Tasks: tasksNavigationSchema,
        Users: Joi.boolean(),
        'Sync Conflicts': Joi.boolean(),
        'Production Planning': Joi.object().keys({
          'Production Orders': Joi.boolean(),
          'Knitting Floor': Joi.boolean(),
          'Linking Floor': Joi.boolean(),
          'Checking Floor': Joi.boolean(),
          'Washing Floor': Joi.boolean(),
          'Boarding Floor': Joi.boolean(),
          'Final Checking Floor': Joi.boolean(),
          'Branding Floor': Joi.boolean(),
          'Re-Boarding Floor': Joi.boolean(),
          'Dispatch Floor': Joi.boolean(),
        'M4 Management': Joi.boolean(),
        'M2 Management': Joi.boolean(),
        'M3 Management': Joi.boolean(),
          'Machine Floor': Joi.boolean(),
          'Warehouse Floor': Joi.boolean()
        }),
        'Yarn Management': Joi.object().keys({
          'Dashboard': Joi.boolean(),
          'Inventory': Joi.boolean(),
          'Cataloguing': Joi.boolean(),
          'Analytics & reports': Joi.boolean(),
          'Purchase Management': Joi.object().keys({
            'Requisition list': Joi.boolean(),
            'Purchase Order': Joi.boolean(),
            'Purchase Order Recevied': Joi.boolean(),
            'Draft POs': Joi.boolean(),
            'PO Return': Joi.boolean(),
            'PO Return Challan': Joi.boolean(),
            'GRN History': Joi.boolean(),
            'Yarn QC': Joi.boolean(),
            'Yarn Storage': Joi.boolean(),
            'Yarn to Vendor': Joi.boolean()
          }),
          'Yarn Issue': yarnIssueNavigationSchema,
          'Yarn Return': Joi.boolean(),
          'Yarn Master': Joi.object().keys({
            'Brand': Joi.boolean(),
            'Yarn Type': Joi.boolean(),
            'Count/Size': Joi.boolean(),
            'Color': Joi.boolean(),
            'Blend': Joi.boolean()
          })
        }),
        'Warehouse Management': Joi.object().keys({
          'Orders': Joi.boolean(),
          'Inward': Joi.boolean(),
          'Clients': Joi.boolean(),
          'Pick&Pack': Joi.boolean(),
          'Layout': Joi.boolean(),
          'Stock': Joi.boolean(),
          'Reports': Joi.boolean()
        }),
        'Vendor PO': Joi.object().keys({
          'Vendor List': Joi.boolean(),
          'Vendor PO Raise': Joi.boolean(),
          'Vendor PO Receive': Joi.boolean(),
          'Secondary Checking': Joi.boolean(),
          'Washing': Joi.boolean(),
          'Boarding': Joi.boolean(),
          'Branding': Joi.boolean(),
          'Final Checking': Joi.boolean(),
          'Dispatch': Joi.boolean(),
          'Counting & Dispatch': Joi.boolean(),
          'GRN': Joi.boolean(),
        'Vendor PO Return': Joi.boolean(),
        'Vendor PO Return Challan': Joi.boolean()
        })
      }),
    })
    .min(1),
};

const updateUserNavigation = {
  params: Joi.object().keys({
    userId: Joi.required().custom(objectId),
  }),
  body: Joi.object()
    .keys({
      navigation: Joi.object().keys({
        Dashboard: dashboardNavigationSchema,
        Reports: reportsNavigationSchema,
        Catalog: Joi.object().keys({
          Items: Joi.boolean(),
          Categories: Joi.boolean(),
          'Raw Material': Joi.boolean(),
          Processes: Joi.boolean(),
          Attributes: Joi.boolean(),
          Machines: Joi.boolean(),
          'Needle Configuration': Joi.boolean(),
          'Team Master': Joi.boolean(),
          'Containers Master': Joi.boolean()
        }).unknown(true),
        Sales: Joi.object().keys({
          'All Sales': Joi.boolean(),
          'Master Sales': Joi.boolean()
        }).unknown(true),
        Stores: Joi.boolean(),
        Analytics: Joi.boolean(),
        'Replenishment Agent': Joi.boolean(),
        'File Manager': Joi.boolean(),
        'Help & Support': Joi.boolean(),
        Tasks: tasksNavigationSchema,
        Users: Joi.boolean(),
        'Sync Conflicts': Joi.boolean(),
        'Production Planning': Joi.object().keys({
          'Production Orders': Joi.boolean(),
          'Knitting Floor': Joi.boolean(),
          'Linking Floor': Joi.boolean(),
          'Checking Floor': Joi.boolean(),
          'Washing Floor': Joi.boolean(),
          'Boarding Floor': Joi.boolean(),
          'Silicon Floor': Joi.boolean(),
          'Secondary Checking Floor': Joi.boolean(),
          'Final Checking Floor': Joi.boolean(),
          'Branding Floor': Joi.boolean(),
          'Re-Boarding Floor': Joi.boolean(),
          'Dispatch Floor': Joi.boolean(),
        'M4 Management': Joi.boolean(),
        'M2 Management': Joi.boolean(),
        'M3 Management': Joi.boolean(),
          'Machine Floor': Joi.boolean(),
          'Warehouse Floor': Joi.boolean()
        }).unknown(true),
        'Yarn Management': Joi.object().keys({
          'Dashboard': Joi.boolean(),
          'Inventory': Joi.boolean(),
          'Cataloguing': Joi.boolean(),
          'Analytics & reports': Joi.boolean(),
          'Purchase Management': Joi.object().keys({
            'Requisition list': Joi.boolean(),
            'Purchase Order': Joi.boolean(),
            'Purchase Order Recevied': Joi.boolean(),
            'Draft POs': Joi.boolean(),
            'PO Return': Joi.boolean(),
            'PO Return Challan': Joi.boolean(),
            'GRN History': Joi.boolean(),
            'Yarn QC': Joi.boolean(),
            'Yarn Storage': Joi.boolean(),
            'Yarn to Vendor': Joi.boolean()
          }).unknown(true),
          'Yarn Issue': yarnIssueNavigationSchema,
          'Yarn Return': Joi.boolean(),
          'Yarn Master': Joi.object().keys({
            'Brand': Joi.boolean(),
            'Yarn Type': Joi.boolean(),
            'Count/Size': Joi.boolean(),
            'Color': Joi.boolean(),
            'Blend': Joi.boolean()
          }).unknown(true)
        }).unknown(true),
        'Warehouse Management': Joi.object().keys({
          'Orders': Joi.boolean(),
          'Inward': Joi.boolean(),
          'Clients': Joi.boolean(),
          'Pick&Pack': Joi.boolean(),
          'Scanning': Joi.boolean(),
          'Billing': Joi.boolean(),
          'Dispatch': Joi.boolean(),
          'Returns': Joi.boolean(),
          'Layout': Joi.boolean(),
          'Stock': Joi.boolean(),
          'Reports': Joi.boolean()
        }).unknown(true),
        'Vendor PO': Joi.object().keys({
          'Vendor List': Joi.boolean(),
          'Vendor PO Raise': Joi.boolean(),
          'Vendor PO Receive': Joi.boolean(),
          'Secondary Checking': Joi.boolean(),
          'Washing': Joi.boolean(),
          'Boarding': Joi.boolean(),
          'Branding': Joi.boolean(),
          'Final Checking': Joi.boolean(),
          'Dispatch': Joi.boolean(),
          'Counting & Dispatch': Joi.boolean(),
          'GRN': Joi.boolean(),
        'Vendor PO Return': Joi.boolean(),
        'Vendor PO Return Challan': Joi.boolean()
        }).unknown(true)
      }).unknown(true).required(),
    })
    .min(1),
};

const deleteUser = {
  params: Joi.object().keys({
    userId: Joi.string().custom(objectId),
  }),
};

export { createUser, getUsers, getUser, updateUser, updateUserNavigation, deleteUser };

