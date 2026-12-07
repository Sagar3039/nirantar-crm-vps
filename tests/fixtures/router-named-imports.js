// Loaded server-side by tests/router-v7.test.js through the repo's vite.config.js: the named imports the app uses.
import { useNavigate, useLocation, useParams, useSearchParams, Link, Navigate, BrowserRouter, Routes, Route,
  UNSAFE_LocationContext, UNSAFE_NavigationContext } from 'react-router-dom';

export const exportsSeen = { useNavigate, useLocation, useParams, useSearchParams, Link, Navigate, BrowserRouter, Routes, Route,
  UNSAFE_LocationContext, UNSAFE_NavigationContext };
